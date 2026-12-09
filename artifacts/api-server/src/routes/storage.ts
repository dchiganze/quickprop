import { randomUUID } from "node:crypto";
import { Router, type IRouter, type Request } from "express";
import { and, eq, inArray, like, or, sql } from "drizzle-orm";
import { agencySettingsTable, branchesTable, businessAgenciesTable, db, documentsTable, propertiesTable, usersTable } from "@workspace/db";
import { currentUser } from "./auth";
import { getActiveAgencyBranchIdsForUser } from "../lib/office-inventory-scope";
import { resolveUploadContentType } from "../lib/upload-content-type";
import { canReadSharedFlyerTemplate, isOwnUploadedFlyerTemplatePath } from "../lib/profile-avatar";

const router: IRouter = Router();
const SIDECAR = "http://127.0.0.1:1106";
const MAX_IMAGE_UPLOAD_BYTES = 50 * 1024 * 1024;
const MAX_DOCUMENT_UPLOAD_BYTES = 25 * 1024 * 1024;
const MAX_AUDIO_UPLOAD_BYTES = 8 * 1024 * 1024;
const MAX_VIDEO_UPLOAD_BYTES = 100 * 1024 * 1024;
const VIDEO_MIME_TYPES = new Set(["video/mp4", "video/quicktime", "video/webm"]);
const AUDIO_MIME_TYPES = new Set([
  "audio/aac",
  "audio/mp4",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "audio/webm",
  "audio/x-m4a",
]);
const PUBLIC_PROPERTY_STATUSES = ["public", "under_offer", "coming_soon"];
const STORED_OBJECT_NAME = /^uploads\/\d+\/[a-f0-9-]+\.[a-z0-9]{1,8}$/i;
function objectDirectory(): string {
  const value = process.env.PRIVATE_OBJECT_DIR;
  if (!value) throw new Error("Object storage is not configured.");
  return value.replace(/\/+$/, "");
}

async function signedObjectUrl(objectName: string, method: "GET" | "PUT"): Promise<string> {
  const fullPath = `${objectDirectory()}/${objectName}`;
  const [, bucketName, ...nameParts] = fullPath.split("/");
  const response = await fetch(`${SIDECAR}/object-storage/signed-object-url`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      bucket_name: bucketName,
      object_name: nameParts.join("/"),
      method,
      expires_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Could not sign object URL (${response.status}).`);
  const data = await response.json() as { signed_url?: string };
  if (!data.signed_url) throw new Error("Object storage did not return a signed URL.");
  return data.signed_url;
}

export async function getPrivateObjectDownloadUrl(objectPath: string): Promise<string> {
  const objectName = objectPath.replace(/^\/objects\//, "");
  if (!STORED_OBJECT_NAME.test(objectName)) {
    throw new Error("Invalid private object path.");
  }
  return signedObjectUrl(objectName, "GET");
}

export async function storePrivateUploadForAgent(
  agentId: number,
  fileName: string,
  contentType: string,
  bytes: Buffer,
): Promise<string> {
  if (!Number.isSafeInteger(agentId) || agentId < 1 || bytes.byteLength < 1) {
    throw new Error("Invalid private upload.");
  }
  const extension = fileName.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8);
  if (!extension || !/^[a-z0-9]{1,8}$/.test(extension)) {
    throw new Error("Unsupported attachment file name.");
  }
  const objectName = `uploads/${agentId}/${randomUUID()}.${extension}`;
  const uploadUrl = await signedObjectUrl(objectName, "PUT");
  const response = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: new Uint8Array(bytes),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Could not store attachment (${response.status}).`);
  return `/objects/${objectName}`;
}

async function canReadStoredMedia(req: Request, objectName: string): Promise<boolean> {
  const mediaUrlSuffix = `/api/storage/objects/${objectName}`;
  const [publicProperty] = await db
    .select({ id: propertiesTable.id })
    .from(propertiesTable)
    .where(and(
      inArray(propertiesTable.status, PUBLIC_PROPERTY_STATUSES),
      or(
        sql`EXISTS (SELECT 1 FROM unnest(${propertiesTable.photos}) AS photo WHERE photo LIKE ${`%${mediaUrlSuffix}`})`,
        sql`${propertiesTable.videoUrl} LIKE ${`%${mediaUrlSuffix}`}`,
      ),
    ))
    .limit(1);
  if (publicProperty) return true;
  const [publicAgentAvatar] = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(and(
      eq(usersTable.status, "active"),
      inArray(usersTable.role, ["agent", "senior_agent", "principal"]),
      like(usersTable.avatarUrl, `%${mediaUrlSuffix}`),
    ))
    .limit(1);
  if (publicAgentAvatar) return true;

  const user = await currentUser(req);
  if (!user) return false;
  if (objectName.startsWith(`uploads/${user.id}/`)) return true;
  if (
    objectName.startsWith("uploads/")
    && !objectName.startsWith(`uploads/${user.id}/`)
    && user.status === "active"
    && ["agent", "senior_agent", "principal", "admin", "administrator", "quickprop_admin"].includes(user.role)
  ) {
    const [templateOwner] = await db.select({
      id: usersTable.id,
      branchId: usersTable.branchId,
      role: usersTable.role,
      flyerTemplatePath: usersTable.flyerTemplatePath,
    }).from(usersTable).where(and(
      eq(usersTable.status, "active"),
      like(usersTable.flyerTemplatePath, `%/objects/${objectName}`),
    )).limit(1);
    if (templateOwner && isOwnUploadedFlyerTemplatePath(templateOwner.flyerTemplatePath ?? "", templateOwner.id)) {
      const agencyBranchIds = await getActiveAgencyBranchIdsForUser(user.branchId);
      if (canReadSharedFlyerTemplate({
        requesterId: user.id,
        requesterRole: user.role,
        templateOwnerId: templateOwner.id,
        templateOwnerRole: templateOwner.role,
        templateOwnerBranchId: templateOwner.branchId,
        activeAgencyBranchIds: agencyBranchIds,
      })) return true;
    }
  }
  if (
    user.status === "active" &&
    ["agent", "senior_agent", "principal"].includes(user.role)
  ) {
    const networkObjectPath = `%/api/storage/objects/${objectName}`;
    const [networkProperty] = await db.select({ id: propertiesTable.id })
      .from(propertiesTable)
      .where(and(
        eq(propertiesTable.networkEnabled, true),
        eq(propertiesTable.availabilityStatus, "available"),
        inArray(propertiesTable.status, ["draft", "internal_only", "public", "private_listing"]),
        sql`EXISTS (
          SELECT 1
          FROM unnest(${propertiesTable.photos}) AS media_path
          WHERE media_path LIKE ${networkObjectPath}
        )`,
      ))
      .limit(1);
    if (networkProperty) return true;
  }
  const agencyBranchIds = await getActiveAgencyBranchIdsForUser(user.branchId);
  if (agencyBranchIds?.length) {
    const directObjectPath = `%/objects/${objectName}`;
    const storageRoutePath = `%/api/storage/objects/${objectName}`;
    const visibleAgencyMedia = or(
      eq(propertiesTable.status, "draft"),
      eq(propertiesTable.pipelineStage, "draft"),
      and(
        inArray(propertiesTable.status, PUBLIC_PROPERTY_STATUSES),
        inArray(propertiesTable.availabilityStatus, ["available", "under_offer"]),
      ),
    );
    const [agencyProperty] = await db.select({ id: propertiesTable.id })
      .from(propertiesTable)
      .where(and(
        inArray(propertiesTable.branchId, agencyBranchIds),
        visibleAgencyMedia,
        or(
          sql`EXISTS (
            SELECT 1
            FROM unnest(${propertiesTable.photos}) AS media_path
            WHERE media_path LIKE ${directObjectPath}
               OR media_path LIKE ${storageRoutePath}
          )`,
          like(propertiesTable.coverImage, directObjectPath),
          like(propertiesTable.coverImage, storageRoutePath),
        ),
      ))
      .limit(1);
    if (agencyProperty) return true;
  }
  const objectPath = `/objects/${objectName}`;
  const [mandate] = await db.select({ propertyId: propertiesTable.id, agentId: propertiesTable.agentId, branchId: propertiesTable.branchId })
    .from(documentsTable)
    .innerJoin(propertiesTable, eq(propertiesTable.id, documentsTable.propertyId))
    .where(and(eq(documentsTable.url, objectPath), eq(documentsTable.category, "mandate")))
    .limit(1);
  if (mandate) {
    if (user.role === "agent" || user.role === "senior_agent") {
      if (mandate.agentId === user.id) return true;
    } else if (user.branchId) {
      const [branch] = await db.select({ agencyId: branchesTable.agencyId })
        .from(branchesTable).where(eq(branchesTable.id, user.branchId)).limit(1);
      if (branch?.agencyId) {
        const [matchingBranch] = await db.select({ id: branchesTable.id })
          .from(branchesTable).where(and(
            eq(branchesTable.id, mandate.branchId ?? -1),
            eq(branchesTable.agencyId, branch.agencyId),
          )).limit(1);
        if (matchingBranch) return true;
      } else if (mandate.branchId === user.branchId) return true;
    }
  }
  // A configured brand logo is shared with signed-in staff, even if an admin
  // uploaded it. This does not grant access to unrelated private uploads.
  const suffix = `%/objects/${objectName}`;
  const [settingsLogo] = await db.select({ id: agencySettingsTable.id })
    .from(agencySettingsTable)
    .where(and(eq(agencySettingsTable.id, 1), like(agencySettingsTable.logoUrl, suffix)))
    .limit(1);
  if (settingsLogo) return true;
  const [agencyLogo] = await db.select({ id: businessAgenciesTable.id })
    .from(businessAgenciesTable)
    .where(like(businessAgenciesTable.logoUrl, suffix)).limit(1);
  return Boolean(agencyLogo);
}

// Native and browser image elements cannot use the app's bearer-token fetch
// client. Resolve private draft media with an authenticated API request, then
// load only the short-lived signed URL in the image element.
router.get("/storage/media-url", async (req, res): Promise<void> => {
  const objectPath = typeof req.query.objectPath === "string" ? req.query.objectPath : "";
  const objectName = objectPath.replace(/^\/objects\//, "");
  if (!objectPath.startsWith("/objects/") || !STORED_OBJECT_NAME.test(objectName)) {
    res.status(404).json({ error: "Object not found" });
    return;
  }
  try {
    if (!await canReadStoredMedia(req, objectName)) {
      res.status(404).json({ error: "Object not found" });
      return;
    }
    const url = await signedObjectUrl(objectName, "GET");
    res.set("Cache-Control", "private, no-store").json({
      url,
      expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    });
  } catch (error) {
    req.log.error({ err: error }, "Unable to resolve stored media");
    res.status(404).json({ error: "Object not found" });
  }
});

// Files are sent directly from the device to object storage. The API only
// grants short-lived PUT URLs, so image bytes never pass through the server.
router.post("/storage/uploads/request-url", async (req, res): Promise<void> => {
  const user = await currentUser(req);
  if (!user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const { name, size, contentType: suppliedContentType } = req.body as Record<string, unknown>;
  const contentType = typeof name === "string"
    ? resolveUploadContentType(name, suppliedContentType)
    : "";
  const isAudio = typeof contentType === "string" && AUDIO_MIME_TYPES.has(contentType);
  const isImage = typeof contentType === "string" && contentType.startsWith("image/");
  const isDocument = typeof contentType === "string" && (
    contentType === "text/plain" ||
    contentType === "text/csv" ||
    contentType === "application/csv" ||
    contentType === "application/pdf" ||
    contentType === "application/vnd.ms-excel" ||
    contentType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    contentType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  );
  if (
    typeof name !== "string" || name.trim().length === 0 ||
    typeof size !== "number" || !Number.isInteger(size) || size < 1 ||
    typeof contentType !== "string" ||
    (isAudio
      ? size > MAX_AUDIO_UPLOAD_BYTES
      : isImage
        ? size > MAX_IMAGE_UPLOAD_BYTES
        : isDocument
          ? size > MAX_DOCUMENT_UPLOAD_BYTES
        : !VIDEO_MIME_TYPES.has(contentType) || size > MAX_VIDEO_UPLOAD_BYTES)
  ) {
    res.status(400).json({ error: "This file is not a supported type or is too large (images up to 50 MB, documents 25 MB, audio 8 MB, video 100 MB)." });
    return;
  }

  const extension = name.split(".").pop()?.replace(/[^a-z0-9]/gi, "").slice(0, 8) || "jpg";
  const objectName = `uploads/${user.id}/${randomUUID()}.${extension}`;
  try {
    const uploadURL = await signedObjectUrl(objectName, "PUT");
    res.json({
      uploadURL,
      objectPath: `/objects/${objectName}`,
      contentType,
      metadata: { name, size, contentType },
    });
  } catch (error) {
    req.log.error({ err: error }, "Unable to request media upload URL");
    res.status(500).json({ error: "Unable to prepare media upload." });
  }
});

// Listing photos are public only through an opaque object path. This route
// generates a fresh, short-lived read URL on every request, keeping photo
// references durable without storing expiring signed URLs in the database.
router.get("/storage/objects/*path", async (req, res): Promise<void> => {
  const rawPath = req.params.path;
  const objectName = Array.isArray(rawPath) ? rawPath.join("/") : rawPath;
  if (!objectName || objectName.includes("..") || !/^uploads\/\d+\/[a-f0-9-]+\.[a-z0-9]{1,8}$/i.test(objectName)) {
    res.status(404).json({ error: "Object not found" });
    return;
  }
  try {
    if (!await canReadStoredMedia(req, objectName)) {
      res.status(404).json({ error: "Object not found" });
      return;
    }
    res.set("Cache-Control", "private, no-store");
    res.redirect(302, await signedObjectUrl(objectName, "GET"));
  } catch (error) {
    req.log.error({ err: error }, "Unable to serve stored media");
    res.status(404).json({ error: "Object not found" });
  }
});

export default router;