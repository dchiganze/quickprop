import { randomUUID } from "node:crypto";
import { Router, type IRouter, type Request, type Response } from "express";
import { eq, and, ilike, or, gte, lte, desc, inArray, type SQL } from "drizzle-orm";
import {
  db,
  propertiesTable,
  branchesTable,
  businessAgenciesTable,
  usersTable,
  priceHistoryTable,
  activityTable,
  sellersTable,
  syncMutationsTable,
  savedPropertiesTable,
  tasksTable,
  viewingsTable,
  documentsTable,
  leadsTable,
  collaborationMatchRequestsTable,
  propertyDuplicateReviewsTable,
  propertySaleConfirmationsTable,
} from "@workspace/db";
import { ai } from "@workspace/integrations-gemini-ai";
import {
  GetAgencyPropertiesResponse,
  ListPropertiesQueryParams,
  ListPropertiesResponse,
  CreatePropertyBody,
  CreatePropertyResponse,
  GetPropertyResponse,
  UpdatePropertyBody,
  UpdatePropertyResponse,
  MarkPropertySoldBody,
  MarkPropertySoldResponse,
  GetPropertyPriceHistoryResponse,
  GetPropertyActivityResponse,
  GetPipelineResponse,
  SharePropertyBody,
  SharePropertyResponse,
  GenerateBrochureResponse,
  GeneratePropertyFlyerCopyResponse,
  GetPropertyFlyerProfileResponse,
  GeneratePropertyAIFlyerBody,
  GeneratePropertyAIFlyerResponse,
  CreateOfflinePropertySnapshotBody,
  CreateOfflinePropertySnapshotResponse,
} from "@workspace/api-zod";
import { parseId, logActivity, logAudit, jsonify } from "../lib/helpers";
import { currentUser } from "./auth";
import { DEFAULT_HOUSEKEEPING_SETTINGS, publicFreshnessLabel } from "../lib/housekeeping";
import { findDuplicateCandidates, normalizeText } from "../lib/multi-agent";
import { queuePrimaryReviewInvitation } from "../lib/agent-reviews";
import { matchPropertyToAlerts } from "../lib/property-alerts";
import { logger } from "../lib/logger";
import { isPublicProperty, syncPropertyToProduction } from "../lib/publication-sync";
import {
  buildFlyerCopyPrompt,
  buildPropertyAIFlyerPrompt,
  FLYER_COPY_SYSTEM_INSTRUCTION,
  PROPERTY_AI_FLYER_SYSTEM_INSTRUCTION,
  normalizePropertyAIFlyer,
  normalizeFlyerCopy,
} from "../lib/property-flyer-copy";
import { canGeneratePropertyAIFlyerForListing } from "../lib/property-ai-flyer-access";
import { hasValidListingPrice, isDraftPropertyState, needsPublicationPhoto } from "../lib/property-drafts";
import { canAssignPropertyToAgent } from "../lib/property-assignment";
import {
  canViewAgencyDraftProperty,
  canViewAgencyInventory,
  getActiveAgencyBranchIdsForUser,
} from "../lib/office-inventory-scope";
import { canSyncOfflineProperty } from "../lib/offline-property-sync";
import {
  createPropertySaleConfirmationToken,
  hashPropertySaleConfirmationToken,
  PROPERTY_SALE_CONFIRMATION_TTL_MS,
  publicPropertySaleConfirmationUrl,
} from "../lib/property-sale-confirmations";

const router: IRouter = Router();

const PIPELINE_STAGES = [
  "draft",
  "awaiting_photos",
  "ready",
  "published",
  "under_offer",
  "sold",
  "archived",
];
const SELLING_STATUSES = ["available", "under_offer", "sold", "withdrawn"] as const;
const AGENCY_PUBLIC_STATUSES = ["public", "under_offer", "coming_soon"];
const AGENCY_PUBLIC_AVAILABILITY_STATUSES = ["available", "under_offer"];

async function activeAgent(agentId: number) {
  const [agent] = await db.select({
    id: usersTable.id,
    branchId: usersTable.branchId,
    role: usersTable.role,
    status: usersTable.status,
  }).from(usersTable).where(eq(usersTable.id, agentId)).limit(1);
  return agent && agent.status === "active" && ["agent", "senior_agent"].includes(agent.role)
    ? agent
    : null;
}

async function canAssignPropertyBranch(user: Awaited<ReturnType<typeof currentUser>>, branchId: number) {
  const [targetBranch] = await db.select({
    id: branchesTable.id,
    agencyId: branchesTable.agencyId,
    status: branchesTable.status,
  }).from(branchesTable).where(eq(branchesTable.id, branchId)).limit(1);
  if (!targetBranch || targetBranch.status !== "active" || !user) return false;
  if (user.branchId == null) return user.role === "admin";
  if (targetBranch.id === user.branchId) return true;
  if (!["admin", "principal"].includes(user.role)) return false;
  const [actorBranch] = await db.select({ agencyId: branchesTable.agencyId })
    .from(branchesTable).where(eq(branchesTable.id, user.branchId)).limit(1);
  return actorBranch?.agencyId != null && actorBranch.agencyId === targetBranch.agencyId;
}

async function canReadAgencyDraft(
  user: Awaited<ReturnType<typeof currentUser>>,
  property: typeof propertiesTable.$inferSelect,
): Promise<boolean> {
  if (!user || !isDraftPropertyState(property.status, property.pipelineStage)) return false;
  return canReadAgencyListing(user, property);
}

async function canReadAgencyListing(
  user: Awaited<ReturnType<typeof currentUser>>,
  property: typeof propertiesTable.$inferSelect,
): Promise<boolean> {
  if (!user) return false;
  if (property.agentId === user.id) return true;
  const activeAgencyBranchIds = await getActiveAgencyBranchIdsForUser(user.branchId);
  let propertyBranchId = property.branchId;
  if (propertyBranchId == null && property.agentId != null) {
    const [assignedAgent] = await db.select({ branchId: usersTable.branchId })
      .from(usersTable)
      .where(eq(usersTable.id, property.agentId))
      .limit(1);
    propertyBranchId = assignedAgent?.branchId ?? null;
  }
  return canViewAgencyDraftProperty(
    user.role,
    user.branchId,
    propertyBranchId,
    activeAgencyBranchIds,
  );
}

function mutationKey(req: Request): string | null {
  const value = req.get("Idempotency-Key")?.trim();
  return value && /^[a-z0-9-]{8,80}$/i.test(value) ? value : null;
}

router.get("/agency/properties", async (req, res): Promise<void> => {
  const user = await currentUser(req);
  if (!user?.branchId) {
    res.status(403).json({ error: "An active agency branch is required to view agency listings." });
    return;
  }

  const [memberBranch] = await db.select({
    agencyId: branchesTable.agencyId,
  }).from(branchesTable).where(eq(branchesTable.id, user.branchId)).limit(1);
  if (memberBranch?.agencyId == null) {
    res.status(404).json({ error: "No agency is assigned to this account." });
    return;
  }

  const [agency] = await db.select({
    id: businessAgenciesTable.id,
    name: businessAgenciesTable.name,
    logoUrl: businessAgenciesTable.logoUrl,
    status: businessAgenciesTable.status,
  }).from(businessAgenciesTable)
    .where(eq(businessAgenciesTable.id, memberBranch.agencyId))
    .limit(1);
  if (!agency || agency.status !== "active") {
    res.status(404).json({ error: "The assigned agency is not active." });
    return;
  }

  const branches = await db.select({
    id: branchesTable.id,
  }).from(branchesTable).where(and(
    eq(branchesTable.agencyId, agency.id),
    eq(branchesTable.status, "active"),
  ));
  const branchIds = branches.map((branch) => branch.id);
  if (!branchIds.includes(user.branchId)) {
    res.status(403).json({ error: "An active agency branch is required to view agency listings." });
    return;
  }

  const rows = await db.select().from(propertiesTable).where(and(
    inArray(propertiesTable.branchId, branchIds),
    inArray(propertiesTable.status, AGENCY_PUBLIC_STATUSES),
    inArray(propertiesTable.availabilityStatus, AGENCY_PUBLIC_AVAILABILITY_STATUSES),
  ));
  const grouped = new Map<number, typeof rows[number]>();
  for (const row of rows) {
    const key = row.canonicalPropertyId ?? row.id;
    const current = grouped.get(key);
    if (!current || row.id === key || row.updatedAt > current.updatedAt) {
      grouped.set(key, row);
    }
  }

  const listings = [...grouped.values()]
    .sort((a, b) => {
      const aDate = a.publishedAt?.getTime() ?? a.createdAt.getTime();
      const bDate = b.publishedAt?.getTime() ?? b.createdAt.getTime();
      return bDate - aDate;
    })
    .map((property) => ({
      id: property.id,
      reference: property.reference,
      title: property.title,
      description: property.description,
      propertyType: property.propertyType,
      listingType: property.listingType,
      status: property.status,
      availabilityStatus: property.availabilityStatus,
      price: property.price,
      currency: property.currency,
      suburb: property.suburb,
      city: property.city,
      address: property.addressVisible ? property.address : null,
      hasTitleDeed: Boolean(property.hasTitleDeed),
      bedrooms: property.bedrooms,
      bathrooms: property.bathrooms,
      parking: property.parking,
      landSize: property.landSize,
      buildingSize: property.buildingSize,
      features: property.features ?? [],
      photos: property.photos ?? [],
      proposedViewingTimes: property.proposedViewingTimes ?? [],
      coverImage: property.coverImage,
      agentId: property.agentId,
      salePrice: property.salePrice,
      soldAt: property.soldAt,
      views: property.views ?? 0,
      enquiries: property.enquiries ?? 0,
      publishedAt: property.publishedAt,
      createdAt: property.createdAt,
      canonicalPropertyId: property.canonicalPropertyId ?? property.id,
      agencyCount: 1,
      lowestPrice: property.price,
      lastAvailabilityVerification: property.lastAvailabilityConfirmedAt,
      freshnessStatus: property.freshnessStatus ?? "new",
      freshnessLabel: publicFreshnessLabel(
        property.freshnessStatus,
        property.lastAvailabilityConfirmedAt,
        property.updatedAt,
      ),
      freshnessScore: property.freshnessScore ?? 0,
      qualityScore: property.qualityScore ?? 0,
    }));

  res.json(GetAgencyPropertiesResponse.parse(jsonify({
    agencyName: agency.name,
    agencyLogoUrl: agency.logoUrl,
    properties: listings,
  })));
});

router.get("/properties", async (req, res): Promise<void> => {
  const q = ListPropertiesQueryParams.safeParse(req.query);
  if (!q.success) {
    res.status(400).json({ error: q.error.message });
    return;
  }
  const f = q.data;
  const conds: SQL[] = [];
  if (f.status === "draft" && f.pipelineStage == null) {
    const draftCondition = or(
      eq(propertiesTable.status, "draft"),
      eq(propertiesTable.pipelineStage, "draft"),
    );
    if (draftCondition) conds.push(draftCondition);
  } else if (f.status) {
    conds.push(eq(propertiesTable.status, f.status));
  }
  if (f.pipelineStage) conds.push(eq(propertiesTable.pipelineStage, f.pipelineStage));
  if (f.listingType) conds.push(eq(propertiesTable.listingType, f.listingType));
  if (f.propertyType) conds.push(eq(propertiesTable.propertyType, f.propertyType));
  if (f.suburb) conds.push(ilike(propertiesTable.suburb, f.suburb));
  const user = await currentUser(req);
  if (f.agencyInventory === "agency") {
    const agencyBranchIds = await getActiveAgencyBranchIdsForUser(user?.branchId);
    if (!user) {
      res.status(401).json({ error: "Sign in to view agency inventory." });
      return;
    }
    if (!canViewAgencyInventory(user.role, user.branchId, agencyBranchIds)) {
      res.status(403).json({ error: "An active branch in your agency is required to view agency inventory." });
      return;
    }
    conds.push(inArray(propertiesTable.branchId, agencyBranchIds!));
    if (f.agentId != null) conds.push(eq(propertiesTable.agentId, f.agentId));
  } else if (user?.role === "agent" || user?.role === "senior_agent") {
    conds.push(eq(propertiesTable.agentId, user.id));
  } else if (f.agentId != null) {
    conds.push(eq(propertiesTable.agentId, f.agentId));
  }
  if (f.minPrice != null) conds.push(gte(propertiesTable.price, f.minPrice));
  if (f.maxPrice != null) conds.push(lte(propertiesTable.price, f.maxPrice));
  if (f.q) {
    const pat = `%${f.q}%`;
    const textCond = or(
      ilike(propertiesTable.title, pat),
      ilike(propertiesTable.reference, pat),
      ilike(propertiesTable.suburb, pat),
      ilike(propertiesTable.address, pat),
      ilike(propertiesTable.description, pat),
    );
    if (textCond) conds.push(textCond);
  }
  const rows = await db
    .select()
    .from(propertiesTable)
    .where(conds.length > 0 ? and(...conds) : undefined)
    .orderBy(desc(propertiesTable.createdAt));
  res.json(ListPropertiesResponse.parse(jsonify(rows)));
});

async function createOfflinePropertySnapshot(req: Request, res: Response): Promise<void> {
  const parsed = CreateOfflinePropertySnapshotBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const user = await currentUser(req);
  if (!user) {
    res.status(401).json({ error: "Not logged in." });
    return;
  }

  const { scope, propertyIds } = parsed.data;
  const activeAgencyBranchIds = scope === "agency"
    ? await getActiveAgencyBranchIdsForUser(user.branchId)
    : undefined;
  if (scope === "agency" && !activeAgencyBranchIds) {
    res.status(403).json({ error: "An active agency branch is required to sync agency listings." });
    return;
  }

  const rows = await db.select().from(propertiesTable)
    .where(inArray(propertiesTable.id, propertyIds));
  if (rows.length !== propertyIds.length || rows.some((property) => !canSyncOfflineProperty(
    scope,
    user.id,
    property,
    activeAgencyBranchIds,
  ))) {
    res.status(404).json({ error: "One or more listings are no longer available to this account." });
    return;
  }

  const rowsById = new Map(rows.map((property) => [property.id, property]));
  const orderedRows = propertyIds.map((id) => rowsById.get(id)!);
  res.json(CreateOfflinePropertySnapshotResponse.parse(jsonify(orderedRows)));
}

router.post("/properties/offline-snapshot", createOfflinePropertySnapshot);
// Keep older Expo Go bundles working while they refresh to the canonical route.
router.post("/offline-snapshot", createOfflinePropertySnapshot);

router.post("/properties", async (req, res): Promise<void> => {
  const parsed = CreatePropertyBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  if (parsed.data.status === "sold") {
    res.status(400).json({ error: "A new property cannot be created as sold. Use the Mark as sold flow to request conveyancer confirmation." });
    return;
  }
  const user = await currentUser(req);
  if (needsPublicationPhoto({
    status: parsed.data.status,
    pipelineStage: parsed.data.pipelineStage,
    photos: parsed.data.photos,
  })) {
    res.status(400).json({ error: "Upload at least one property photo before publishing. You can save this property as a draft without photos." });
    return;
  }
  const draftState = isDraftPropertyState(
    parsed.data.status ?? "draft",
    parsed.data.pipelineStage ?? "draft",
  );
  if (!hasValidListingPrice(parsed.data.price, parsed.data.priceOnApplication)) {
    res.status(400).json({ error: "Enter a price greater than zero or select POA before saving this property." });
    return;
  }
  const requestedAgentId = parsed.data.agentId
    ?? (user && ["agent", "senior_agent"].includes(user.role) ? user.id : undefined);
  let assignedAgentId: number | null = null;
  let assignmentBranchId = parsed.data.branchId ?? user?.branchId ?? null;
  if (requestedAgentId != null) {
    if (!canAssignPropertyToAgent(user, requestedAgentId)) {
      res.status(403).json({ error: "Administrator access is required to assign a listing to another agent." });
      return;
    }
    const agent = await activeAgent(requestedAgentId);
    if (!agent) {
      res.status(400).json({ error: "Choose an active agent before saving this property." });
      return;
    }
    assignmentBranchId ??= agent.branchId;
    if (!agent.branchId || agent.branchId !== assignmentBranchId) {
      res.status(400).json({ error: "The assigned agent must belong to the property's branch." });
      return;
    }
    if (!await canAssignPropertyBranch(user, assignmentBranchId)) {
      res.status(403).json({ error: "Choose an active branch in your agency for this property." });
      return;
    }
    assignedAgentId = agent.id;
  }
  if (draftState && !assignedAgentId) {
    res.status(400).json({ error: "Assign an active agent before saving this property as a draft." });
    return;
  }
  if (draftState && assignmentBranchId == null) {
    res.status(409).json({ error: "Assign this account to a branch before creating a property draft." });
    return;
  }
  const requestKey = mutationKey(req);
  const {
    sellerName,
    sellerPhone,
    sellerEmail,
    sellerNotes,
    ...propertyData
  } = parsed.data;
  const propertyInput = {
    ...propertyData,
    ...(propertyData.priceOnApplication ? { price: 0 } : {}),
    agentId: assignedAgentId,
    branchId: assignmentBranchId ?? propertyData.branchId,
    proposedViewingTimes: propertyData.proposedViewingTimes?.map((time) => time.toISOString()),
    privateNotes: sellerNotes?.trim() || propertyData.privateNotes,
  };
  const result = await db.transaction(async (tx) => {
    let mutationId: number | null = null;
    if (requestKey && user) {
      const [claim] = await tx
        .insert(syncMutationsTable)
        .values({ actorId: user.id, mutationKey: requestKey, resourceType: "property" })
        .onConflictDoNothing()
        .returning();
      if (!claim) {
        const [existingClaim] = await tx.select().from(syncMutationsTable).where(and(
          eq(syncMutationsTable.actorId, user.id),
          eq(syncMutationsTable.mutationKey, requestKey),
          eq(syncMutationsTable.resourceType, "property"),
        ));
        if (!existingClaim?.resourceId) throw new Error("Sync mutation did not complete.");
        const [existing] = await tx.select().from(propertiesTable).where(eq(propertiesTable.id, existingClaim.resourceId));
        if (!existing) throw new Error("Sync mutation resource is unavailable.");
        return { row: existing, created: false };
      }
      mutationId = claim.id;
    }
    const temporaryReference = `pending-${randomUUID()}`;
    const [seller] = sellerName?.trim()
      ? await tx.insert(sellersTable).values({
          name: sellerName.trim(),
          phone: sellerPhone?.trim() || null,
          email: sellerEmail?.trim() || null,
          notes: sellerNotes?.trim() || null,
        }).returning()
      : [];
    const [created] = await tx
      .insert(propertiesTable)
      .values({
        ...propertyInput,
        agentId: assignedAgentId,
        branchId: assignmentBranchId ?? propertyData.branchId,
        sellerId: seller?.id ?? propertyData.sellerId,
        reference: temporaryReference,
        normalizedAddress: normalizeText(propertyData.address),
      })
      .returning();
    const [row] = await tx
      .update(propertiesTable)
      .set({ reference: `QP-${String(created.id).padStart(4, "0")}` })
      .where(eq(propertiesTable.id, created.id))
      .returning();
    if (mutationId) {
      await tx.update(syncMutationsTable).set({ resourceId: row.id }).where(eq(syncMutationsTable.id, mutationId));
    }
    await tx.insert(priceHistoryTable).values({
      propertyId: row.id,
      price: row.price,
      changedBy: user?.name ?? null,
    });
    return { row, created: true };
  });
  if (result.created) {
    void matchPropertyToAlerts(result.row.id).catch((error) => {
      logger.warn({ propertyId: result.row.id, error }, "Property alert matching failed");
    });
    // The listing is committed at this point. Duplicate review and audit work
    // must not turn a successful publish into a failed response that the app
    // mistakes for an unsynced upload.
    void (async () => {
      try {
        const duplicateMatches = await findDuplicateCandidates({
          address: result.row.address,
          suburb: result.row.suburb,
          city: result.row.city,
          propertyType: result.row.propertyType,
          bedrooms: result.row.bedrooms,
          bathrooms: result.row.bathrooms,
          landSize: result.row.landSize,
          buildingSize: result.row.buildingSize,
          price: result.row.price,
          description: result.row.description,
          photos: result.row.photos,
        }, result.row.id);
        const possibleDuplicate = duplicateMatches[0];
        if (possibleDuplicate) {
          await db.insert(propertyDuplicateReviewsTable).values({
            sourcePropertyId: result.row.id,
            candidatePropertyId: possibleDuplicate.property.id,
            confidenceScore: possibleDuplicate.confidenceScore,
            matchingFields: possibleDuplicate.matchingFields,
            imageMatches: possibleDuplicate.imageMatches,
          });
          await db.update(propertiesTable).set({ duplicateStatus: "review" }).where(eq(propertiesTable.id, result.row.id));
        }
        await logActivity("created", `New mandate ${result.row.reference}: ${result.row.title}`, "property", result.row.id, user?.name);
        await logAudit("created", "property", result.row.id, `Created ${result.row.reference}`, user?.id, user?.name);
      } catch (error) {
        logger.warn({ propertyId: result.row.id, error }, "Post-create property processing failed");
      }
    })();
  }
  res.status(201).json(CreatePropertyResponse.parse(jsonify(result.row)));
});

router.get("/properties/:id", async (req, res): Promise<void> => {
  const id = parseId(req);
  const user = await currentUser(req);
  const [row] = await db.select().from(propertiesTable).where(eq(propertiesTable.id, id));
  if (!row) {
    res.status(404).json({ error: "Property not found" });
    return;
  }
  if ((user?.role === "agent" || user?.role === "senior_agent") && row.agentId !== user.id) {
    const canReadSharedProperty = isDraftPropertyState(row.status, row.pipelineStage)
      ? await canReadAgencyDraft(user, row)
      : isPublicProperty(row) && await canReadAgencyListing(user, row);
    if (!canReadSharedProperty) {
      res.status(404).json({ error: "Property not found" });
      return;
    }
  }
  res.json(GetPropertyResponse.parse(jsonify(row)));
});

router.patch("/properties/:id", async (req, res): Promise<void> => {
  const id = parseId(req);
  const parsed = UpdatePropertyBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const user = await currentUser(req);
  const ownership = user?.role === "agent" || user?.role === "senior_agent"
    ? and(eq(propertiesTable.id, id), eq(propertiesTable.agentId, user.id))
    : eq(propertiesTable.id, id);
  const [existing] = await db.select().from(propertiesTable).where(ownership);
  if (!existing) {
    res.status(404).json({ error: "Property not found" });
    return;
  }
  const nextStatus = parsed.data.status ?? existing.status;
  const nextPipelineStage = parsed.data.status === "draft"
    ? "draft"
    : parsed.data.status === "public"
      ? "published"
      : parsed.data.pipelineStage ?? existing.pipelineStage;
  const draftState = isDraftPropertyState(nextStatus, nextPipelineStage);
  const nextPrice = parsed.data.price ?? existing.price;
  const nextPriceOnApplication = parsed.data.priceOnApplication ?? existing.priceOnApplication;
  if (!hasValidListingPrice(nextPrice, nextPriceOnApplication)) {
    res.status(400).json({ error: "Enter a price greater than zero or select POA before saving this property." });
    return;
  }
  const requestedAgentId = parsed.data.agentId === undefined ? existing.agentId : parsed.data.agentId;
  let assignmentBranchId = parsed.data.branchId ?? existing.branchId ?? null;
  if (requestedAgentId != null) {
    const agent = await activeAgent(requestedAgentId);
    if (!agent) {
      res.status(400).json({ error: "Choose an active agent before saving this property." });
      return;
    }
    assignmentBranchId ??= agent.branchId;
    if (!agent.branchId || agent.branchId !== assignmentBranchId) {
      res.status(400).json({ error: "The assigned agent must belong to the property's branch." });
      return;
    }
    if (!await canAssignPropertyBranch(user, assignmentBranchId)) {
      res.status(403).json({ error: "Choose an active branch in your agency for this property." });
      return;
    }
  } else if (draftState) {
    res.status(400).json({ error: "Assign an active agent before saving this property as a draft." });
    return;
  }
  if (draftState && assignmentBranchId == null) {
    res.status(409).json({ error: "Assign this property to an active branch before saving it as a draft." });
    return;
  }
  if (needsPublicationPhoto({
    status: parsed.data.status ?? existing.status,
    pipelineStage: parsed.data.pipelineStage,
    photos: parsed.data.photos ?? existing.photos,
  })) {
    res.status(400).json({ error: "Upload at least one property photo before publishing. You can save this property as a draft without photos." });
    return;
  }
  if (parsed.data.salePrice != null && parsed.data.salePrice <= 0) {
    res.status(400).json({ error: "Sale price must be positive when provided." });
    return;
  }
  if (parsed.data.availabilityStatus && !SELLING_STATUSES.includes(parsed.data.availabilityStatus as typeof SELLING_STATUSES[number])) {
    res.status(400).json({ error: "Invalid selling status." });
    return;
  }
  const requestedSellingStatus = parsed.data.availabilityStatus
    ?? (["under_offer", "sold", "withdrawn"].includes(parsed.data.status ?? "") ? parsed.data.status : undefined);
  if (requestedSellingStatus === "sold") {
    res.status(409).json({ error: "Use the Mark as sold flow to request conveyancer confirmation." });
    return;
  }
  const {
    sellerName,
    sellerPhone,
    sellerEmail,
    sellerNotes,
    ...propertyData
  } = parsed.data;
  let sellerId = propertyData.sellerId ?? existing.sellerId;
  if (sellerName?.trim()) {
    if (sellerId) {
      await db.update(sellersTable).set({
        name: sellerName.trim(),
        phone: sellerPhone?.trim() || null,
        email: sellerEmail?.trim() || null,
        notes: sellerNotes?.trim() || null,
      }).where(eq(sellersTable.id, sellerId));
    } else {
      const [seller] = await db.insert(sellersTable).values({
        name: sellerName.trim(),
        phone: sellerPhone?.trim() || null,
        email: sellerEmail?.trim() || null,
        notes: sellerNotes?.trim() || null,
      }).returning();
      sellerId = seller.id;
    }
  }
  const normalizedData = {
    ...propertyData,
    ...(propertyData.priceOnApplication ? { price: 0 } : {}),
    sellerId,
    proposedViewingTimes: propertyData.proposedViewingTimes?.map((time) => time.toISOString()),
    soldAt: propertyData.soldAt?.toISOString(),
    privateNotes: sellerNotes?.trim() || propertyData.privateNotes,
    mandateType: propertyData.mandateType === "exclusive" ? "sole" : propertyData.mandateType,
  };
  const update: Record<string, unknown> = { ...normalizedData, updatedAt: new Date() };
  if (requestedAgentId != null) {
    update.agentId = requestedAgentId;
    update.branchId = assignmentBranchId;
  }
  if (parsed.data.status === "public" && existing.status !== "public") {
    const publishedAt = new Date();
    update.publishedAt = publishedAt;
    update.lastAvailabilityConfirmedAt = publishedAt;
    update.nextConfirmationAt = new Date(
      publishedAt.getTime() + DEFAULT_HOUSEKEEPING_SETTINGS.firstConfirmationDays * 86400000,
    );
    update.freshnessStatus = "fresh";
    update.freshnessScore = 100;
    update.daysSinceConfirmation = 0;
    update.staleSince = null;
    update.pipelineStage = "published";
  } else if (parsed.data.status === "draft") {
    update.pipelineStage = "draft";
    update.publishedAt = null;
  }
  const existingSellingStatus = ["available", "under_offer", "sold", "withdrawn"].includes(existing.availabilityStatus)
    ? existing.availabilityStatus
    : existing.status;
  const sellingStatusChanged = requestedSellingStatus != null && requestedSellingStatus !== existingSellingStatus;
  if (requestedSellingStatus === "under_offer") {
    update.availabilityStatus = "under_offer";
    update.pipelineStage = "under_offer";
  } else if (requestedSellingStatus === "sold") {
    update.availabilityStatus = "sold";
    update.pipelineStage = "sold";
    update.freshnessStatus = "inactive";
    update.nextConfirmationAt = null;
    update.soldBy = user?.id ?? null;
    // Preserve the legacy mobile behavior for status-only sold updates while
    // allowing the Office flow to leave the sale date blank.
    if (parsed.data.status === "sold" && parsed.data.soldAt == null && existing.soldAt == null) {
      update.soldAt = new Date();
    }
  } else if (requestedSellingStatus === "withdrawn") {
    update.availabilityStatus = "withdrawn";
    update.pipelineStage = "archived";
    update.freshnessStatus = "inactive";
    update.nextConfirmationAt = null;
  } else if (requestedSellingStatus === "available") {
    update.availabilityStatus = "available";
    if (existing.pipelineStage === "under_offer") update.pipelineStage = "published";
  }
  const [row] = await db
    .update(propertiesTable)
    .set(update)
    .where(ownership)
    .returning();

  if (row && (isPublicProperty(row) || isPublicProperty(existing))) {
    try {
      await syncPropertyToProduction(row);
    } catch (error) {
      req.log.error({ err: error, propertyId: id }, "Unable to publish property update");
      res.status(502).json({
        error: "The listing was saved, but it could not be published to the live QuickProp site yet.",
      });
      return;
    }
  }

  if (parsed.data.price != null && parsed.data.price !== existing.price) {
    await db.insert(priceHistoryTable).values({
      propertyId: id,
      price: parsed.data.price,
      previousPrice: existing.price,
      changedBy: user?.name ?? null,
    });
    await logActivity("price_change", `${row.reference} price changed to $${row.price.toLocaleString()}`, "property", id, user?.name);
  }
  if (parsed.data.status && parsed.data.status !== existing.status) {
    await logActivity("status_change", `${row.reference} moved to ${row.status.replace(/_/g, " ")}`, "property", id, user?.name);
    if (!sellingStatusChanged && ["sold", "rented", "withdrawn", "archived"].includes(parsed.data.status)) {
      await queuePrimaryReviewInvitation(id, parsed.data.status);
    }
  }
  if (sellingStatusChanged) {
    await logActivity("status_change", `${row.reference} selling status changed to ${requestedSellingStatus?.replace(/_/g, " ")}`, "property", id, user?.name);
    if (["sold", "withdrawn"].includes(requestedSellingStatus ?? "")) {
      await queuePrimaryReviewInvitation(id, requestedSellingStatus!);
    }
  }
  if (["public", "under_offer", "coming_soon"].includes(row.status)) {
    void matchPropertyToAlerts(row.id).catch((error) => {
      logger.warn({ propertyId: row.id, error }, "Property alert matching failed");
    });
  }
  await logAudit("edited", "property", id, `Updated ${row.reference}`, user?.id, user?.name);
  res.json(UpdatePropertyResponse.parse(jsonify(row)));
});

router.post("/properties/:id/mark-sold", async (req, res): Promise<void> => {
  const id = parseId(req);
  const parsed = MarkPropertySoldBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const user = await currentUser(req);
  if (!user) {
    res.status(401).json({ error: "Not logged in." });
    return;
  }
  const conveyancerEmail = parsed.data.conveyancerEmail?.trim().toLowerCase() || null;
  const conveyancerPhone = parsed.data.conveyancerPhone?.trim() || null;
  if (!conveyancerEmail && !conveyancerPhone) {
    res.status(400).json({ error: "Add an email address or phone number for the conveyancer." });
    return;
  }
  const ownership = user?.role === "agent" || user?.role === "senior_agent"
    ? and(eq(propertiesTable.id, id), eq(propertiesTable.agentId, user.id))
    : eq(propertiesTable.id, id);
  if (parsed.data.salePrice != null && (!Number.isFinite(parsed.data.salePrice) || parsed.data.salePrice <= 0)) {
    res.status(400).json({ error: "Sale price must be positive when provided." });
    return;
  }
  const now = new Date();
  const token = createPropertySaleConfirmationToken();
  const expiresAt = new Date(now.getTime() + PROPERTY_SALE_CONFIRMATION_TTL_MS);
  const result = await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(propertiesTable).where(ownership).for("update").limit(1);
    if (!existing) return null;
    if (existing.listingType !== "sale") return "not_sale" as const;
    const [row] = await tx.update(propertiesTable).set({
      status: "sold",
      pipelineStage: "sold",
      availabilityStatus: "sold",
      freshnessStatus: "inactive",
      nextConfirmationAt: null,
      salePrice: parsed.data.salePrice ?? existing.salePrice,
      soldAt: parsed.data.soldAt ?? now,
      soldBy: user.id,
      updatedAt: now,
    }).where(eq(propertiesTable.id, id)).returning();
    const [confirmation] = await tx.insert(propertySaleConfirmationsTable).values({
      propertyId: id,
      requestedBy: user.id,
      tokenHash: hashPropertySaleConfirmationToken(token),
      conveyancerName: parsed.data.conveyancerName.trim(),
      conveyancerEmail,
      conveyancerPhone,
      status: "pending",
      expiresAt,
      confirmedAt: null,
      createdAt: now,
      updatedAt: now,
    }).onConflictDoUpdate({
      target: propertySaleConfirmationsTable.propertyId,
      set: {
        requestedBy: user.id,
        tokenHash: hashPropertySaleConfirmationToken(token),
        conveyancerName: parsed.data.conveyancerName.trim(),
        conveyancerEmail,
        conveyancerPhone,
        status: "pending",
        expiresAt,
        confirmedAt: null,
        updatedAt: now,
      },
    }).returning();
    return { row, confirmation };
  });
  if (!result) {
    res.status(404).json({ error: "Property not found" });
    return;
  }
  if (result === "not_sale") {
    res.status(409).json({ error: "Only sale listings can be marked as sold." });
    return;
  }
  const { row, confirmation } = result;
  await logActivity("status_change", `${row.reference} marked as sold, awaiting conveyancer confirmation`, "property", id, user.name);
  await logAudit("edited", "property", id, `Marked ${row.reference} as sold; conveyancer confirmation requested`, user.id, user.name);
  await queuePrimaryReviewInvitation(id, "sold");
  res.json(MarkPropertySoldResponse.parse({
    property: jsonify(row),
    confirmationUrl: publicPropertySaleConfirmationUrl(token),
    expiresAt: confirmation.expiresAt.toISOString(),
  }));
});

router.delete("/properties/:id", async (req, res): Promise<void> => {
  const id = parseId(req);
  const user = await currentUser(req);
  const ownership = user?.role === "agent" || user?.role === "senior_agent"
    ? and(eq(propertiesTable.id, id), eq(propertiesTable.agentId, user.id))
    : eq(propertiesTable.id, id);
  const row = await db.transaction(async (tx) => {
    const [property] = await tx.select({ id: propertiesTable.id, reference: propertiesTable.reference })
      .from(propertiesTable)
      .where(ownership);
    if (!property) return null;

    // Keep independent leads and tasks, but detach them before removing the
    // listing. Other dependent records have no useful meaning without it.
    await tx.update(tasksTable).set({ propertyId: null }).where(eq(tasksTable.propertyId, id));
    await tx.update(leadsTable).set({ propertyId: null }).where(eq(leadsTable.propertyId, id));
    await tx.delete(viewingsTable).where(eq(viewingsTable.propertyId, id));
    await tx.delete(documentsTable).where(eq(documentsTable.propertyId, id));
    await tx.delete(savedPropertiesTable).where(eq(savedPropertiesTable.propertyId, id));
    await tx.delete(collaborationMatchRequestsTable).where(eq(collaborationMatchRequestsTable.propertyId, id));
    await tx.delete(priceHistoryTable).where(eq(priceHistoryTable.propertyId, id));
    const [deleted] = await tx.delete(propertiesTable).where(ownership).returning();
    return deleted;
  });
  if (!row) {
    // A queued client may retry after the first delete committed but before it
    // received the 204 response. Treat that retry as complete so it cannot
    // block later offline mutations.
    res.sendStatus(204);
    return;
  }
  await logAudit("deleted", "property", id, `Deleted ${row.reference}`, user?.id, user?.name);
  res.sendStatus(204);
});

router.get("/properties/:id/price-history", async (req, res): Promise<void> => {
  const id = parseId(req);
  const user = await currentUser(req);
  const [property] = await db.select().from(propertiesTable).where(eq(propertiesTable.id, id));
  if (!property) {
    res.status(404).json({ error: "Property not found" });
    return;
  }
  if (
    (user?.role === "agent" || user?.role === "senior_agent")
    && property.agentId !== user.id
    && !await canReadAgencyDraft(user, property)
  ) {
    res.status(404).json({ error: "Property not found" });
    return;
  }
  const rows = await db
    .select()
    .from(priceHistoryTable)
    .where(eq(priceHistoryTable.propertyId, id))
    .orderBy(desc(priceHistoryTable.changedAt));
  res.json(GetPropertyPriceHistoryResponse.parse(jsonify(rows)));
});

router.get("/properties/:id/activity", async (req, res): Promise<void> => {
  const id = parseId(req);
  const user = await currentUser(req);
  const [property] = await db.select().from(propertiesTable).where(eq(propertiesTable.id, id));
  if (!property) {
    res.status(404).json({ error: "Property not found" });
    return;
  }
  if (
    (user?.role === "agent" || user?.role === "senior_agent")
    && property.agentId !== user.id
    && !await canReadAgencyDraft(user, property)
  ) {
    res.status(404).json({ error: "Property not found" });
    return;
  }
  const rows = await db
    .select()
    .from(activityTable)
    .where(and(eq(activityTable.entityType, "property"), eq(activityTable.entityId, id)))
    .orderBy(desc(activityTable.createdAt));
  res.json(GetPropertyActivityResponse.parse(jsonify(rows)));
});

router.post("/properties/:id/share", async (req, res): Promise<void> => {
  const id = parseId(req);
  const parsed = SharePropertyBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const user = await currentUser(req);
  const propertyCondition = user?.role === "agent" || user?.role === "senior_agent"
    ? and(eq(propertiesTable.id, id), eq(propertiesTable.agentId, user.id))
    : eq(propertiesTable.id, id);
  const [existing] = await db.select().from(propertiesTable).where(propertyCondition);
  if (!existing) {
    res.status(404).json({ error: "Property not found" });
    return;
  }
  if (isPublicProperty(existing)) {
    try {
      await syncPropertyToProduction(existing);
    } catch (error) {
      req.log.error({ err: error, propertyId: id }, "Unable to publish property before sharing");
      res.status(502).json({ error: "The listing could not be published to the live QuickProp site yet." });
      return;
    }
  }
  await db
    .update(propertiesTable)
    .set({ shares: existing.shares + 1 })
    .where(eq(propertiesTable.id, id));
  const url = `${req.protocol}://${req.get("host")}/properties/${existing.reference.toLowerCase()}`;
  await logActivity("share", `${existing.reference} shared via ${parsed.data.channel}`, "property", id, user?.name);
  res.json(
    SharePropertyResponse.parse({
      url,
      qrData: url,
    }),
  );
});

router.post("/properties/:id/flyer-copy", async (req, res): Promise<void> => {
  const id = parseId(req);
  const user = await currentUser(req);
  const [property] = await db.select().from(propertiesTable).where(eq(propertiesTable.id, id));
  if (!property || !isPublicProperty(property)) {
    res.status(404).json({ error: "Published property not found" });
    return;
  }

  try {
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: [{
        role: "user",
        parts: [{
          text: buildFlyerCopyPrompt({
            title: property.title,
            description: property.description,
            propertyType: property.propertyType,
            listingType: property.listingType,
            suburb: property.suburb,
            city: property.city,
            bedrooms: property.bedrooms,
            bathrooms: property.bathrooms,
            parking: property.parking,
            landSize: property.landSize,
            buildingSize: property.buildingSize,
            features: property.features,
          }),
        }],
      }],
      config: { systemInstruction: FLYER_COPY_SYSTEM_INSTRUCTION, maxOutputTokens: 8192 },
    });

    const copy = normalizeFlyerCopy(response.text);
    if (!copy) {
      res.status(502).json({ error: "AI did not return usable flyer copy. Please try again." });
      return;
    }
    res.json(GeneratePropertyFlyerCopyResponse.parse({ copy }));
  } catch (error) {
    logger.error({ error, propertyId: id, userId: user?.id }, "Flyer copy generation failed");
    res.status(503).json({ error: "AI flyer copy is temporarily unavailable. Please try again." });
  }
});

router.get("/properties/:id/flyer-profile", async (req, res): Promise<void> => {
  const id = parseId(req);
  const user = await currentUser(req);
  if (!user) {
    res.status(401).json({ error: "Sign in to view flyer details." });
    return;
  }

  const [property] = await db.select().from(propertiesTable).where(eq(propertiesTable.id, id));
  if (
    !property
    || (!isPublicProperty(property) && !isDraftPropertyState(property.status, property.pipelineStage))
    || !await canReadAgencyListing(user, property)
    || property.agentId == null
  ) {
    res.status(404).json({ error: "Listing or assigned agent not found." });
    return;
  }

  const [agent] = await db.select({
    id: usersTable.id,
    name: usersTable.name,
    phone: usersTable.phone,
    agencyName: businessAgenciesTable.name,
    branchId: usersTable.branchId,
    role: usersTable.role,
    status: usersTable.status,
    flyerTemplatePath: usersTable.flyerTemplatePath,
  }).from(usersTable)
    .leftJoin(branchesTable, eq(branchesTable.id, usersTable.branchId))
    .leftJoin(businessAgenciesTable, eq(businessAgenciesTable.id, branchesTable.agencyId))
    .where(eq(usersTable.id, property.agentId))
    .limit(1);
  if (
    !agent
    || agent.status !== "active"
    || !["agent", "senior_agent", "principal"].includes(agent.role)
  ) {
    res.status(404).json({ error: "Listing or assigned agent not found." });
    return;
  }

  res.json(GetPropertyFlyerProfileResponse.parse({
    agentId: agent.id,
    name: agent.name,
    phone: agent.phone ?? null,
    agencyName: agent.agencyName ?? null,
    templatePath: agent.flyerTemplatePath ?? null,
  }));
});

router.post("/properties/:id/ai-flyer", async (req, res): Promise<void> => {
  const id = parseId(req);
  const user = await currentUser(req);
  if (!user) {
    res.status(401).json({ error: "Sign in to generate an AI flyer." });
    return;
  }
  const request = GeneratePropertyAIFlyerBody.safeParse(req.body);
  if (!request.success) {
    res.status(400).json({ error: "Enter a flyer style description between 3 and 300 characters." });
    return;
  }
  const [property] = await db.select().from(propertiesTable).where(eq(propertiesTable.id, id));
  if (!property) {
    res.status(404).json({ error: "Property not found" });
    return;
  }
  const isPublic = isPublicProperty(property);
  const isDraft = isDraftPropertyState(property.status, property.pipelineStage);
  const isAssignedAgent = ["agent", "senior_agent"].includes(user.role)
    && property.agentId === user.id;
  const canViewDraftWithinAgency = isDraft && await canReadAgencyDraft(user, property);
  if (!canGeneratePropertyAIFlyerForListing({
    isPublic,
    isDraft,
    isAssignedAgent,
    canViewDraftWithinAgency,
  })) {
    res.status(404).json({ error: "Property not found" });
    return;
  }

  try {
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: [{
        role: "user",
        parts: [{
          text: buildPropertyAIFlyerPrompt({
            title: property.title,
            description: property.description,
            propertyType: property.propertyType,
            listingType: property.listingType,
            suburb: property.suburb,
            city: property.city,
            bedrooms: property.bedrooms,
            bathrooms: property.bathrooms,
            parking: property.parking,
            landSize: property.landSize,
            buildingSize: property.buildingSize,
            features: property.features,
          }, request.data.stylePrompt),
        }],
      }],
      config: {
        systemInstruction: PROPERTY_AI_FLYER_SYSTEM_INSTRUCTION,
        responseMimeType: "application/json",
        maxOutputTokens: 8192,
      },
    });

    const result = normalizePropertyAIFlyer(response.text);
    if (!result) {
      res.status(502).json({ error: "AI did not return a usable flyer design. Please try again." });
      return;
    }
    res.json(GeneratePropertyAIFlyerResponse.parse(result));
  } catch (error) {
    logger.error({ error, propertyId: id, userId: user?.id }, "AI flyer generation failed");
    res.status(503).json({ error: "AI flyer generation is temporarily unavailable. Please try again." });
  }
});

router.post("/properties/:id/brochure", async (req, res): Promise<void> => {
  const id = parseId(req);
  const user = await currentUser(req);
  const propertyCondition = user?.role === "agent" || user?.role === "senior_agent"
    ? and(eq(propertiesTable.id, id), eq(propertiesTable.agentId, user.id))
    : eq(propertiesTable.id, id);
  const [existing] = await db.select().from(propertiesTable).where(propertyCondition);
  if (!existing) {
    res.status(404).json({ error: "Property not found" });
    return;
  }
  await db.update(propertiesTable).set({ hasBrochure: true }).where(eq(propertiesTable.id, id));
  await logActivity("brochure", `Brochure generated for ${existing.reference}`, "property", id, user?.name);
  res.json(
    GenerateBrochureResponse.parse({
      propertyId: id,
      url: `https://quickprop.co.zw/brochures/${existing.reference.toLowerCase()}.pdf`,
      generatedAt: new Date().toISOString(),
    }),
  );
});

router.get("/pipeline", async (_req, res): Promise<void> => {
  const rows = await db.select().from(propertiesTable).orderBy(desc(propertiesTable.updatedAt));
  const board = PIPELINE_STAGES.map((stage) => ({
    stage,
    properties: rows.filter((r) => r.pipelineStage === stage),
  }));
  res.json(GetPipelineResponse.parse(jsonify(board)));
});

export default router;
