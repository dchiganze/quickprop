import { and, count, desc, eq, gte, inArray, or } from "drizzle-orm";
import {
  agentNetworkMatchesTable,
  agentNetworkRequirementsTable,
  agentNetworkSubmissionsTable,
  collaborationMatchRequestsTable,
  db,
  priceHistoryTable,
  propertiesTable,
  type AgentNetworkAttachment,
  type AgentNetworkExtraction,
} from "@workspace/db";
import { logAudit } from "../lib/helpers";
import {
  AgentNetworkConfirmationError,
  cancelAgentNetworkSubmissionForAgent,
  confirmAgentNetworkSubmissionForAgent,
  findActiveNetworkAgentByWhatsAppPhone,
  searchAgentNetworkListingsForAgent,
} from "../routes/agent-network";
import { collaborationRequestUpdateRole } from "./collaboration-request-permissions";
import { isPublicProperty, syncPropertyToProduction } from "./publication-sync";
import { getPrivateObjectDownloadUrl, storePrivateUploadForAgent } from "../routes/storage";
import { extractAgentNetworkSubmission } from "./agent-network-extraction";
import {
  getWhatsAppMessageText,
  parseWhatsAppCommand,
  type WhatsAppBotReply,
  type WhatsAppBotResponse,
  type WhatsAppCommand,
  type WhatsAppIncomingMessage,
} from "./agent-network-whatsapp";
import {
  AttachmentReadError,
  AttachmentSetupError,
  downloadWhatsAppAttachment,
  mediaFromWhatsAppMessage,
} from "./whatsapp-agent-media";
import {
  formatWhatsAppListingEditValue,
  parseWhatsAppListingEdits,
  type WhatsAppListingEdit,
} from "./whatsapp-agent-listing-edit";

const MAX_EXTRACTIONS_PER_HOUR = 12;
const PAGE_SIZE = 8;
const LISTING_PAGE_SIZE = 8;
const MAIN_MENU_ROWS = [
  { id: "qp:add", title: "Add Listings" },
  { id: "qp:manage", title: "Edit/Remove Listings" },
  { id: "qp:network", title: "View Requests/Matches" },
];

type NetworkAgent = NonNullable<Awaited<ReturnType<typeof findActiveNetworkAgentByWhatsAppPhone>>>;

function buttonsReply(body: string, buttons: Array<{ id: string; title: string }>): WhatsAppBotReply {
  return { kind: "buttons", body, buttons };
}

function menuReply(body: string): WhatsAppBotReply {
  return {
    kind: "list",
    body,
    buttonText: "Choose option",
    sections: [{ title: "QuickProp menu", rows: MAIN_MENU_ROWS }],
  };
}

function mainMenuReply(agent: NetworkAgent): WhatsAppBotReply {
  const firstName = agent.name.trim().split(/\s+/)[0] || "there";
  return greetingMenuReply(firstName);
}

export function greetingMenuReply(firstName: string): WhatsAppBotReply {
  return menuReply(
    `Hi ${firstName}, Welcome to QuickProp, your property matching platform. Search for a property that you're after or choose from these options, or simply type what you want to do in the chat.`,
  );
}

function manageListingsReply(): WhatsAppBotReply {
  return buttonsReply("Choose what you want to do with your listings.", [
    { id: "qp:edit_list", title: "Edit listing" },
    { id: "qp:remove", title: "Remove listing" },
    { id: "qp:menu", title: "Main menu" },
  ]);
}

function addListingReply(): WhatsAppBotReply {
  return buttonsReply(
    "Send listing details as text, a photo, PDF, spreadsheet, or voice note. I’ll tell you what I understood and show a review. Nothing is saved or shared until you choose an action. You can also type a property search or buyer request.",
    [
      { id: "qp:manage", title: "Manage listings" },
      { id: "qp:network", title: "Requests/Matches" },
      { id: "qp:menu", title: "Main menu" },
    ],
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function pendingSubmission(agentId: number, submissionId?: number) {
  const [submission] = await db.select().from(agentNetworkSubmissionsTable)
    .where(and(
      eq(agentNetworkSubmissionsTable.agentId, agentId),
      eq(agentNetworkSubmissionsTable.sourceChannel, "whatsapp"),
      eq(agentNetworkSubmissionsTable.status, "needs_review"),
      ...(submissionId ? [eq(agentNetworkSubmissionsTable.id, submissionId)] : []),
    ))
    .orderBy(desc(agentNetworkSubmissionsTable.createdAt))
    .limit(1);
  return submission ?? null;
}

function itemData(item: AgentNetworkExtraction["items"][number]): Record<string, unknown> {
  return item.intent === "property"
    ? (item.property ?? {})
    : item.intent === "buyer_requirement"
      ? (item.buyerRequirement ?? {})
      : {};
}

function summaryForItem(item: AgentNetworkExtraction["items"][number], number: number): string {
  if (item.reviewStatus === "confirmed") return `${number}. Saved`;
  const data = itemData(item);
  if (item.intent === "property") {
    const title = typeof data.title === "string" && data.title.trim() ? data.title.trim() : "title missing";
    const price = typeof data.price === "number" ? `${String(data.currency ?? "USD")} ${data.price.toLocaleString()}` : "price missing";
    const location = [data.suburb, data.city].filter((part) => typeof part === "string" && part.trim()).join(", ");
    const beds = typeof data.bedrooms === "number" ? ` · ${data.bedrooms} beds` : "";
    const features = Array.isArray(data.features) ? data.features.slice(0, 3).join(", ") : "";
    const propertyType = typeof data.propertyType === "string" && data.propertyType.trim()
      ? ` · ${data.propertyType.trim()}`
      : "";
    const listingType = typeof data.listingType === "string" && data.listingType.trim()
      ? ` for ${data.listingType.trim()}`
      : "";
    return `${number}. Listing — ${title}${propertyType}${listingType} · ${price}${location ? ` · ${location}` : ""}${beds}${features ? ` · ${features}` : ""}`;
  }
  if (item.intent === "buyer_requirement") {
    const budget = [
      typeof data.budgetMin === "number" ? Number(data.budgetMin).toLocaleString() : "",
      typeof data.budgetMax === "number" ? Number(data.budgetMax).toLocaleString() : "",
    ].filter(Boolean).join("–");
    const areas = Array.isArray(data.areas) ? data.areas.slice(0, 3).join(", ") : "";
    return `${number}. Buyer need — ${String(data.propertyType ?? "property type missing")} ${String(data.listingType ?? "")}${budget ? ` · ${String(data.currency ?? "USD")} ${budget}` : ""}${areas ? ` · ${areas}` : ""}`;
  }
  return `${number}. I need clarification: ${item.clarificationQuestion || "send this again starting with Listing: or Buyer requirement:"}`;
}

function describeExtractedItems(items: AgentNetworkExtraction["items"]): string {
  const listingCount = items.filter((item) => item.intent === "property").length;
  const buyerRequestCount = items.filter((item) => item.intent === "buyer_requirement").length;
  const clarificationCount = items.filter((item) => item.intent === "unknown").length;
  const descriptions = [
    listingCount ? `${listingCount} listing${listingCount === 1 ? "" : "s"}` : "",
    buyerRequestCount ? `${buyerRequestCount} buyer request${buyerRequestCount === 1 ? "" : "s"}` : "",
    clarificationCount ? `${clarificationCount} item${clarificationCount === 1 ? "" : "s"} needing details` : "",
  ].filter(Boolean);
  return `I found ${descriptions.join(", ")} to review.`;
}

export function previewReply(
  extraction: AgentNetworkExtraction | null,
  page = 1,
  intro?: string,
  submissionId?: number,
): WhatsAppBotReply {
  const items = extraction?.items ?? [];
  if (!items.length) {
    return menuReply([
      intro,
      "I couldn’t identify a listing or buyer request, so nothing was saved. Please resend with a short note starting “Listing:” or “Buyer requirement:”.",
    ].filter(Boolean).join("\n"));
  }
  const pageItems = items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (!pageItems.length) return menuReply(`There are no items on page ${page}. Use the page buttons to navigate, or send HELP for the main menu.`);
  const lastPage = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const pendingItems = items.filter((item) => item.reviewStatus === "needs_review");
  const pendingRows = pageItems.flatMap((item, index) => {
    const itemNumber = (page - 1) * PAGE_SIZE + index + 1;
    if (item.reviewStatus !== "needs_review") return [];
    const kind = item.intent === "property" ? "Listing" : item.intent === "buyer_requirement" ? "Buyer need" : "Needs details";
    const data = itemData(item);
    const rowTitle = `${kind} ${itemNumber}`;
    const rowDescription = item.intent === "property"
      ? [data.suburb, typeof data.price === "number" ? `${String(data.currency ?? "USD")} ${data.price.toLocaleString()}` : ""]
        .filter(Boolean).join(" · ") || "Tap to review"
      : item.intent === "buyer_requirement"
        ? [data.propertyType, ...(Array.isArray(data.areas) ? data.areas.slice(0, 2) : [])]
          .filter((part): part is string => typeof part === "string" && Boolean(part)).join(" · ") || "Tap to review"
        : item.clarificationQuestion || "Tap to review";
    return [{
      id: submissionId ? `qp:review:${submissionId}:${itemNumber}` : `qp:review:${itemNumber}`,
      title: rowTitle,
      description: rowDescription,
    }];
  });
  const navRows = [
    ...(page > 1 ? [{
      id: submissionId ? `qp:review_page:${submissionId}:${page - 1}` : `qp:review_page:${page - 1}`,
      title: "Previous page",
    }] : []),
    ...(page < lastPage ? [{
      id: submissionId ? `qp:review_page:${submissionId}:${page + 1}` : `qp:review_page:${page + 1}`,
      title: "Next page",
    }] : []),
  ];
  const confirmedCount = items.filter((item) => item.reviewStatus === "confirmed").length;
  const pendingCount = pendingItems.length;
  const skippedCount = items.filter((item) => item.reviewStatus === "skipped").length;
  const statusLine = pendingCount > 0
    ? confirmedCount > 0
      ? `${confirmedCount} item${confirmedCount === 1 ? "" : "s"} already confirmed; ${pendingCount} still waiting for review.`
      : "Nothing has been saved or shared yet."
    : confirmedCount > 0
      ? `${confirmedCount} item${confirmedCount === 1 ? "" : "s"} confirmed and saved${skippedCount ? `; ${skippedCount} skipped and not saved` : ""}.`
      : `No items are waiting for review${skippedCount ? `; ${skippedCount} skipped and not saved` : ""}.`;
  const itemSummary = pendingCount > 0
    ? describeExtractedItems(pendingItems)
    : `This message contained ${describeExtractedItems(items).replace(/^I found /, "").replace(/ to review\.$/, ".")}`;
  const body = [
    intro,
    `${itemSummary} Page ${page} of ${lastPage}.`,
    statusLine,
    pendingRows.length
      ? "Tap “Choose item” below to see what I understood and decide what to do next."
      : pendingCount > 0
        ? "There is nothing to review on this page. Use Next page to continue."
        : "You can add another listing or view your saved listings below.",
  ].filter(Boolean).join("\n");
  if (pendingCount === 0) {
    return buttonsReply(body, [
      { id: "qp:add", title: "Add listing" },
      { id: "qp:view", title: "View listings" },
      { id: "qp:menu", title: "Main menu" },
    ]);
  }
  return {
    kind: "list",
    body,
    buttonText: pendingRows.length ? "Choose item" : "Page options",
    sections: [{ title: `Review items ${page}/${lastPage}`, rows: [...pendingRows, ...navRows].slice(0, 10) }],
  };
}

export function reviewItemReply(
  item: AgentNetworkExtraction["items"][number],
  itemNumber: number,
  submissionId: number,
): WhatsAppBotReply {
  if (item.intent === "unknown") {
    return buttonsReply(
      `I couldn’t identify item ${itemNumber} clearly, so nothing was saved. ${item.clarificationQuestion || "Please resend it starting with Listing: or Buyer requirement:"}`,
      [
        { id: "qp:add", title: "Resend details" },
        { id: `qp:review_page:${submissionId}:1`, title: "Review items" },
        { id: "qp:menu", title: "Main menu" },
      ],
    );
  }
  const property = item.intent === "property";
  const buttons = property
    ? [
      { id: `qp:confirm_share:${submissionId}:${itemNumber}`, title: "Publish listing" },
      { id: `qp:edit:${submissionId}:${itemNumber}`, title: "Edit this listing" },
      { id: `qp:review_more:${submissionId}:${itemNumber}`, title: "More options" },
    ]
    : [
      { id: `qp:confirm_private:${submissionId}:${itemNumber}`, title: "Save privately" },
      { id: `qp:edit:${submissionId}:${itemNumber}`, title: "Edit requirement" },
      { id: `qp:review_more:${submissionId}:${itemNumber}`, title: "More options" },
    ];
  const actionNote = property
    ? "Nothing has been saved or shared yet. “Publish listing” shares it for Agent Network matching only, not publicly. Choose “Edit this listing” to correct details, or “More options” to save privately or cancel."
    : "Nothing has been saved yet. “Save privately” keeps this buyer request on your profile. Choose “Edit requirement” to correct details, or “More options” to cancel.";
  return buttonsReply(
    `I understood this as:\n${summaryForItem(item, itemNumber)}\n\n${actionNote}`,
    buttons,
  );
}

export function isDirectBuyerSearch(
  message: WhatsAppIncomingMessage,
  extraction: AgentNetworkExtraction,
): boolean {
  if (!["text", "image", "document", "audio"].includes(message.type) || extraction.items.length !== 1) return false;
  const text = getWhatsAppMessageText(message);
  if (/^\s*(?:buyer\s+(?:requirement|request)|save(?:\s+this)?\s+buyer\s+(?:requirement|request))\s*:/i.test(text)) {
    return false;
  }
  const item = extraction.items[0];
  const buyerRequirement = item?.buyerRequirement;
  if (item?.intent !== "buyer_requirement" || !buyerRequirement) return false;
  if (buyerRequirement.buyerName || buyerRequirement.phone || buyerRequirement.email) return false;
  return true;
}

type DirectSearchResult = {
  needsDetails: boolean;
  matches: Array<{
    listing: {
      id: number;
      agentId: number | null;
      reference: string;
      title: string;
      price: number;
      currency: string;
      suburb: string;
      city: string;
      bedrooms: number | null;
      propertyType: string;
      listingType: string;
      photos: string[] | null;
      coverImage: string | null;
    };
    matchPercent: number;
  }>;
};

function storedObjectPathFromPhoto(photo: string): string | null {
  if (/^https:\/\//i.test(photo)) return null;
  const match = /\/objects\/(uploads\/\d+\/[a-f0-9-]+\.[a-z0-9]{1,8})$/i.exec(photo);
  return match ? `/objects/${match[1]}` : null;
}

async function whatsappPhotoUrl(listing: DirectSearchResult["matches"][number]["listing"]): Promise<string | undefined> {
  const photo = [listing.photos?.[0], listing.coverImage]
    .find((value): value is string => typeof value === "string" && value.trim().length > 0)?.trim();
  if (!photo) return undefined;
  const storedPath = storedObjectPathFromPhoto(photo);
  if (storedPath) return getPrivateObjectDownloadUrl(storedPath);
  try {
    const url = new URL(photo);
    return url.protocol === "https:" && !url.username && !url.password ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

export async function directBuyerSearchReply(
  result: DirectSearchResult,
  requesterAgentId: number,
): Promise<WhatsAppBotResponse> {
  if (result.needsDetails) {
    return buttonsReply(
      "Tell me at least one search detail, such as an area, maximum price, bedroom count, or property type. No buyer request was saved to your profile.",
      [
        { id: "qp:search_again", title: "New search" },
        { id: "qp:menu", title: "Main menu" },
      ],
    );
  }

  if (!result.matches.length) {
    return buttonsReply([
      "I couldn’t find Agent Network listings matching all of those details.",
      "You can widen the area, raise the budget, or adjust the bedroom requirement. No buyer request was saved to your profile.",
      "Tap “Expand search” to send revised criteria, or start a new search.",
    ].join("\n"), [
      { id: "qp:expand_search", title: "Expand search" },
      { id: "qp:search_again", title: "New search" },
      { id: "qp:menu", title: "Main menu" },
    ]);
  }

  const matches = result.matches.slice(0, 10);
  const replies = await Promise.all(matches.map(async ({ listing, matchPercent }, index): Promise<WhatsAppBotReply> => {
    const price = listing.price > 0 ? `${listing.currency} ${listing.price.toLocaleString()}` : "Price on request";
    const location = [listing.suburb, listing.city].filter(Boolean).join(", ");
    const bedrooms = listing.bedrooms ? `${listing.bedrooms} bed ` : "";
    const isOwnListing = listing.agentId === requesterAgentId;
    const body = [
      `${index + 1}/${matches.length} · ${listing.reference} — ${listing.title}`,
      `${bedrooms}${listing.propertyType} for ${listing.listingType} · ${price}${location ? ` · ${location}` : ""} · ${matchPercent}% match`,
      ...(isOwnListing ? ["Your listing"] : []),
    ].join("\n");
    const hasConfiguredPhoto = Boolean(listing.photos?.some((value) => value.trim()) || listing.coverImage?.trim());
    let imageUrl: string | undefined;
    let photoUnavailable = false;
    try {
      imageUrl = await whatsappPhotoUrl(listing);
      photoUnavailable = hasConfiguredPhoto && !imageUrl;
    } catch {
      photoUnavailable = hasConfiguredPhoto;
    }
    const messageBody = photoUnavailable ? `${body}\nPhoto unavailable` : body;
    const buttons = [
      ...(!isOwnListing
        ? [{ id: `qp:request_collab:${listing.id}`, title: "Request collab" }]
        : []),
      ...(index === matches.length - 1
        ? [
          { id: "qp:search_again", title: "New Search" },
          { id: "qp:menu", title: "Main Menu" },
        ]
        : []),
    ];
    if (buttons.length) {
      return {
        kind: "buttons",
        body: messageBody,
        buttons,
        ...(imageUrl ? { imageUrl } : {}),
      };
    }
    return imageUrl
      ? { kind: "image", body: messageBody, imageUrl }
      : { kind: "text", body: messageBody };
  }));
  return { kind: "sequence", replies };
}

function expandSearchReply(): WhatsAppBotReply {
  return buttonsReply(
    "Send a revised search with the changes you want, such as nearby areas, a higher maximum price, or fewer bedrooms. I’ll search the new criteria without saving a buyer request to your profile.",
    [
      { id: "qp:search_again", title: "New search" },
      { id: "qp:menu", title: "Main menu" },
    ],
  );
}

function newSearchReply(): WhatsAppBotReply {
  return buttonsReply(
    "Send a property search in your own words, for example: “Find me a 3 bedroom home in Avondale under USD 275,000.” It won’t be saved as a buyer request to your profile.",
    [
      { id: "qp:expand_search", title: "Expand search" },
      { id: "qp:menu", title: "Main menu" },
    ],
  );
}

const ACTIVE_COLLABORATION_REQUEST_STATUSES = ["pending", "approved"] as const;

async function requestCollaborationReply(agent: NetworkAgent, propertyId: number): Promise<WhatsAppBotReply> {
  const finish = (body: string) => buttonsReply(body, [
    { id: "qp:search_again", title: "New Search" },
    { id: "qp:menu", title: "Main Menu" },
  ]);
  const [property] = await db.select({
    id: propertiesTable.id,
    agentId: propertiesTable.agentId,
    branchId: propertiesTable.branchId,
    reference: propertiesTable.reference,
    status: propertiesTable.status,
    availabilityStatus: propertiesTable.availabilityStatus,
    collaborationEnabled: propertiesTable.collaborationEnabled,
  }).from(propertiesTable).where(eq(propertiesTable.id, propertyId)).limit(1);
  if (!property || property.status !== "public" || property.availabilityStatus !== "available"
    || !property.collaborationEnabled || !property.agentId || !property.branchId) {
    return finish("This listing is no longer available for collaboration.");
  }
  if (property.agentId === agent.id) {
    return finish("This is your own listing, so you can’t request collaboration on it.");
  }
  const [existing] = await db.select({ id: collaborationMatchRequestsTable.id })
    .from(collaborationMatchRequestsTable)
    .where(and(
      eq(collaborationMatchRequestsTable.requesterId, agent.id),
      eq(collaborationMatchRequestsTable.propertyId, property.id),
      inArray(collaborationMatchRequestsTable.status, [...ACTIVE_COLLABORATION_REQUEST_STATUSES]),
    )).limit(1);
  if (existing) {
    return finish(`You already have an open collaboration request for ${property.reference}.`);
  }
  try {
    await db.insert(collaborationMatchRequestsTable).values({
      requesterId: agent.id,
      propertyOwnerId: property.agentId,
      propertyId: property.id,
      message: null,
    });
  } catch (error) {
    if ((error as { code?: string }).code !== "23505") throw error;
    return finish(`You already have an open collaboration request for ${property.reference}.`);
  }
  return finish(
    `Your collaboration request for ${property.reference} was sent. The owner can review it in QuickProp; contact details remain hidden until it is accepted.`,
  );
}

function moreReviewOptionsReply(
  item: AgentNetworkExtraction["items"][number],
  itemNumber: number,
  submissionId: number,
): WhatsAppBotReply {
  const rows = [
    ...(item.intent === "property"
      ? [{ id: `qp:confirm_private:${submissionId}:${itemNumber}`, title: "Save privately" }]
      : []),
    { id: `qp:cancel_pending:${submissionId}`, title: "Cancel all items" },
    { id: `qp:review:${submissionId}:${itemNumber}`, title: "Back to item" },
  ];
  return {
    kind: "list",
    body: [
      `More options for item ${itemNumber}.`,
      item.intent === "property"
        ? "Save privately keeps the listing as a draft on your profile. Cancel all items discards every pending item."
        : "Cancel all items discards every pending item.",
      "Choose Back to item to return to the extracted details.",
    ].join("\n"),
    buttonText: "More options",
    sections: [{
      title: "Submission actions",
      rows,
    }],
  };
}

function parseFieldValue(field: string, value: string): unknown {
  const numericFields = new Set([
    "price", "budget_min", "budget_max", "bedrooms", "bathrooms", "parking",
    "land_size", "building_size", "bedrooms_min", "bedrooms_max",
  ]);
  const arrayFields = new Set([
    "features", "areas", "required_features", "preferred_features", "other_preferences",
  ]);
  if (numericFields.has(field)) {
    const normalized = value.replace(/[^\d.-]/g, "");
    const number = Number(normalized);
    if (!Number.isFinite(number) || (field.startsWith("bedrooms") || ["bedrooms", "bathrooms", "parking"].includes(field))
      && !Number.isInteger(number)) {
      throw new Error(`${field} must be a valid number.`);
    }
    return number;
  }
  if (arrayFields.has(field)) {
    return value.split(/[|,]/).map((part) => part.trim()).filter(Boolean).slice(0, 24);
  }
  return value.trim().slice(0, field === "description" ? 5000 : 500);
}

function applyItemUpdates(
  item: AgentNetworkExtraction["items"][number],
  assignments: Array<{ field: string; value: string }>,
): AgentNetworkExtraction["items"][number] {
  const propertyFields = new Set([
    "title", "property_type", "listing_type", "price", "currency", "suburb", "city",
    "bedrooms", "bathrooms", "parking", "land_size", "building_size", "features", "description",
  ]);
  const requirementFields = new Set([
    "property_type", "listing_type", "budget_min", "budget_max", "currency", "areas",
    "bedrooms_min", "bedrooms_max", "required_features", "preferred_features",
    "other_preferences", "financing", "urgency",
  ]);
  const isProperty = item.intent === "property";
  const allowedFields = isProperty ? propertyFields : requirementFields;
  if (item.intent === "unknown") {
    throw new Error("This item needs clarification. Resend it starting with Listing: or Buyer requirement:.");
  }
  const target = isProperty ? { ...(item.property ?? {}) } : { ...(item.buyerRequirement ?? {}) };
  for (const { field, value } of assignments) {
    if (!allowedFields.has(field)) throw new Error(`I cannot update “${field}” for this item.`);
    const key = field.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());
    target[key] = parseFieldValue(field, value);
  }
  return isProperty
    ? { ...item, property: target, reviewStatus: "needs_review" }
    : { ...item, buyerRequirement: target, reviewStatus: "needs_review" };
}

async function updatePendingItem(
  agentId: number,
  submissionId: number,
  itemNumber: number,
  assignments: Array<{ field: string; value: string }>,
): Promise<AgentNetworkExtraction> {
  return db.transaction(async (tx) => {
    const [submission] = await tx.select().from(agentNetworkSubmissionsTable)
      .where(and(
        eq(agentNetworkSubmissionsTable.id, submissionId),
        eq(agentNetworkSubmissionsTable.agentId, agentId),
        eq(agentNetworkSubmissionsTable.sourceChannel, "whatsapp"),
        eq(agentNetworkSubmissionsTable.status, "needs_review"),
      ))
      .for("update");
    if (!submission?.extraction) throw new Error("There is no pending WhatsApp submission to update.");
    const extraction = submission.extraction as AgentNetworkExtraction;
    const index = itemNumber - 1;
    if (!Number.isSafeInteger(index) || index < 0 || index >= extraction.items.length) {
      throw new Error("That item number does not exist. Choose Review items to see the pending rows.");
    }
    const current = extraction.items[index]!;
    if (current.reviewStatus !== "needs_review") throw new Error("That item has already been saved and can no longer be edited here.");
    extraction.items[index] = applyItemUpdates(current, assignments);
    await tx.update(agentNetworkSubmissionsTable).set({
      extraction,
      updatedAt: new Date(),
    }).where(eq(agentNetworkSubmissionsTable.id, submission.id));
    return extraction;
  });
}

async function createWhatsAppSubmission(
  agent: NetworkAgent,
  message: WhatsAppIncomingMessage,
  phoneNumberId: string,
  messageText: string,
): Promise<{ submissionId: number; reply: WhatsAppBotResponse }> {
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
  const [recentCount] = await db.select({ count: count() })
    .from(agentNetworkSubmissionsTable)
    .where(and(
      eq(agentNetworkSubmissionsTable.agentId, agent.id),
      gte(agentNetworkSubmissionsTable.createdAt, hourAgo),
    ));
  if ((recentCount?.count ?? 0) >= MAX_EXTRACTIONS_PER_HOUR) {
    return { submissionId: 0, reply: menuReply("I received your message, but reached the hourly AI review limit. Nothing was saved. Please try again in an hour.") };
  }

  let attachments: AgentNetworkAttachment[] = [];
  let files: Array<{ fileName: string; contentType: string; bytes: Buffer }> = [];
  const incomingMedia = mediaFromWhatsAppMessage(message);
  if (incomingMedia) {
    const downloaded = await downloadWhatsAppAttachment(incomingMedia.kind, incomingMedia.payload, phoneNumberId);
    const storagePath = await storePrivateUploadForAgent(
      agent.id,
      downloaded.fileName,
      downloaded.contentType,
      downloaded.bytes,
    );
    attachments = [{
      fileName: downloaded.fileName,
      contentType: downloaded.contentType,
      sizeBytes: downloaded.bytes.byteLength,
      storagePath,
    }];
    files = [{ fileName: downloaded.fileName, contentType: downloaded.contentType, bytes: downloaded.bytes }];
  } else if (message.type !== "text") {
    return {
      submissionId: 0,
      reply: menuReply("I can’t read this format, so nothing was saved. Send text, a JPEG/PNG photo, PDF, CSV/Excel spreadsheet, or voice note."),
    };
  }
  if (!messageText && !files.length) {
    return { submissionId: 0, reply: menuReply("I didn’t receive any listing details or buyer request, so nothing was saved. Send the details as text or attach a supported file.") };
  }

  const [submission] = await db.insert(agentNetworkSubmissionsTable).values({
    agentId: agent.id,
    branchId: agent.branchId,
    sourceChannel: "whatsapp",
    sourceText: messageText.slice(0, 12_000),
    attachments,
    status: "processing",
  }).returning();
  try {
    const extraction = await extractAgentNetworkSubmission({ message: messageText, files });
    if (isDirectBuyerSearch(message, extraction)) {
      const item = extraction.items[0]!;
      const result = await searchAgentNetworkListingsForAgent(agent.id, item.buyerRequirement ?? {});
      await db.update(agentNetworkSubmissionsTable).set({
        status: "cancelled",
        extraction: null,
        updatedAt: new Date(),
      }).where(eq(agentNetworkSubmissionsTable.id, submission.id));
      return { submissionId: 0, reply: await directBuyerSearchReply(result, agent.id) };
    }
    const [row] = await db.update(agentNetworkSubmissionsTable).set({
      extraction,
      status: "needs_review",
      updatedAt: new Date(),
    }).where(eq(agentNetworkSubmissionsTable.id, submission.id)).returning();
    const intro = message.type === "audio"
      ? "Voice note received."
      : message.type === "image"
        ? "Photo received."
        : message.type === "document"
          ? "File received."
          : "Message received.";
    return { submissionId: row.id, reply: previewReply(extraction, 1, intro, row.id) };
  } catch (error) {
    await db.update(agentNetworkSubmissionsTable).set({
      status: "failed",
      updatedAt: new Date(),
    }).where(eq(agentNetworkSubmissionsTable.id, submission.id));
    throw new Error("I could not read that message. Please try a clearer text or resend the file.", { cause: error });
  }
}

function formatMatches(result: unknown): string {
  if (!isRecord(result) || !Array.isArray(result.matches) || result.matches.length === 0) {
    return "No Agent Network matches were found yet.";
  }
  const matches = result.matches.slice(0, 5).flatMap((match, index) => {
    if (!isRecord(match) || !isRecord(match.listing)) return [];
    const listing = match.listing;
    const price = typeof listing.price === "number"
      ? `${String(listing.currency ?? "USD")} ${listing.price.toLocaleString()}`
      : "";
    const location = [listing.suburb, listing.city].filter((part) => typeof part === "string").join(", ");
    return [`${index + 1}. ${String(listing.title ?? "Listing")} · ${price}${location ? ` · ${location}` : ""} · ${String(match.matchPercent ?? 0)}% match`];
  });
  return matches.length
    ? `Top matches:\n${matches.join("\n")}\nOpen the Agent Network Matches tab to respond. Contact details remain hidden until both agents agree.`
    : "No Agent Network matches were found yet.";
}

async function agentListings(agentId: number) {
  return db.select({
    id: propertiesTable.id,
    reference: propertiesTable.reference,
    title: propertiesTable.title,
    propertyType: propertiesTable.propertyType,
    listingType: propertiesTable.listingType,
    price: propertiesTable.price,
    currency: propertiesTable.currency,
    suburb: propertiesTable.suburb,
    city: propertiesTable.city,
    bedrooms: propertiesTable.bedrooms,
    status: propertiesTable.status,
    availabilityStatus: propertiesTable.availabilityStatus,
    pipelineStage: propertiesTable.pipelineStage,
  }).from(propertiesTable)
    .where(eq(propertiesTable.agentId, agentId))
    .orderBy(desc(propertiesTable.updatedAt))
    .limit(500);
}

type AgentListing = Awaited<ReturnType<typeof agentListings>>[number];

function canWithdrawListing(listing: Pick<AgentListing, "status" | "availabilityStatus">): boolean {
  return !["sold", "rented", "archived", "withdrawn"].includes(listing.status)
    && !["sold", "let", "withdrawn"].includes(listing.availabilityStatus);
}

function listingDescription(listing: AgentListing): string {
  const price = listing.price > 0
    ? `${listing.currency || "USD"} ${listing.price.toLocaleString()}`
    : "Price not set";
  const location = [listing.suburb, listing.city].filter(Boolean).join(", ");
  const beds = listing.bedrooms ? `${listing.bedrooms} bed · ` : "";
  return `${beds}${price}${location ? ` · ${location}` : ""}`;
}

async function listingSelectionReply(
  agentId: number,
  page: number,
  mode: "view" | "remove" | "edit",
): Promise<WhatsAppBotReply> {
  const allListings = await agentListings(agentId);
  const available = mode === "remove" ? allListings.filter(canWithdrawListing) : allListings;
  if (!available.length) {
    return menuReply(mode === "remove"
      ? "You have no active listings to remove. Choose Edit/Remove Listings to review your listings, or Add Listings to create one."
      : "You don’t have any listings saved on your agent profile yet. Choose Add Listings to create your first one.");
  }
  const safePage = Math.max(1, Math.min(100, page));
  const start = (safePage - 1) * LISTING_PAGE_SIZE;
  const entries = available.slice(start, start + LISTING_PAGE_SIZE);
  if (!entries.length) return menuReply("There are no more listings on that page.");
  const lastPage = Math.max(1, Math.ceil(available.length / LISTING_PAGE_SIZE));
  const actionPrefix = mode === "view" ? "view_select" : mode === "edit" ? "edit_select" : "remove_select";
  const rows = entries.map((listing) => ({
    id: `qp:${actionPrefix}:${listing.id}`,
    title: `${listing.reference} ${listing.title}`.slice(0, 24),
    description: listingDescription(listing),
  }));
  if (safePage > 1) {
    rows.push({
      id: `qp:${mode}_page:${safePage - 1}`,
      title: "Previous page",
      description: "Show earlier listings",
    });
  }
  if (safePage < lastPage) {
    rows.push({
      id: `qp:${mode}_page:${safePage + 1}`,
      title: "Next page",
      description: "Show more listings",
    });
  }
  return {
    kind: "list",
    body: mode === "remove"
      ? `Choose an active listing to withdraw from the marketplace (page ${safePage}/${lastPage}).`
      : mode === "edit"
        ? `Choose one of your listings to edit (page ${safePage}/${lastPage}).`
        : `Choose one of your listings to view its details (page ${safePage}/${lastPage}).`,
    buttonText: "Choose listing",
    sections: [{ title: mode === "remove" ? "Active listings" : "Your listings", rows }],
  };
}

async function getAgentListing(agentId: number, listingId: number) {
  const [listing] = await db.select({
    id: propertiesTable.id,
    reference: propertiesTable.reference,
    title: propertiesTable.title,
    description: propertiesTable.description,
    propertyType: propertiesTable.propertyType,
    listingType: propertiesTable.listingType,
    price: propertiesTable.price,
    currency: propertiesTable.currency,
    suburb: propertiesTable.suburb,
    city: propertiesTable.city,
    bedrooms: propertiesTable.bedrooms,
    bathrooms: propertiesTable.bathrooms,
    parking: propertiesTable.parking,
    landSize: propertiesTable.landSize,
    buildingSize: propertiesTable.buildingSize,
    status: propertiesTable.status,
    availabilityStatus: propertiesTable.availabilityStatus,
    pipelineStage: propertiesTable.pipelineStage,
  }).from(propertiesTable).where(and(
    eq(propertiesTable.id, listingId),
    eq(propertiesTable.agentId, agentId),
  )).limit(1);
  return listing ?? null;
}

async function startListingEdit(agent: NetworkAgent, listingId: number): Promise<WhatsAppBotReply> {
  const listing = await getAgentListing(agent.id, listingId);
  if (!listing) return menuReply("I couldn’t find that listing on your agent profile.");

  await db.update(agentNetworkSubmissionsTable).set({
    status: "cancelled",
    updatedAt: new Date(),
  }).where(and(
    eq(agentNetworkSubmissionsTable.agentId, agent.id),
    eq(agentNetworkSubmissionsTable.sourceChannel, "whatsapp"),
    inArray(agentNetworkSubmissionsTable.status, ["editing_property", "edit_review"]),
  ));

  const [session] = await db.insert(agentNetworkSubmissionsTable).values({
    agentId: agent.id,
    branchId: agent.branchId,
    sourceChannel: "whatsapp",
    sourceText: `Edit listing ${listing.reference}`,
    status: "editing_property",
    propertyId: listing.id,
  }).returning({ id: agentNetworkSubmissionsTable.id });

  return buttonsReply(
    `${listing.reference} — ${listing.title}\nCurrent: ${listingDescription(listing)}\n\nSend up to four fields to change in one message. Example:\nUPDATE price=275000; landSize=1000; suburb=Avondale\n\nI’ll show a review before anything is saved.`,
    [
      { id: `qp:edit_cancel:${session!.id}`, title: "Cancel edit" },
      { id: "qp:edit_list", title: "Choose another" },
      { id: "qp:menu", title: "Main menu" },
    ],
  );
}

const EDIT_FIELD_LABELS: Record<keyof WhatsAppListingEdit, string> = {
  title: "Title",
  description: "Description",
  propertyType: "Property type",
  listingType: "Listing type",
  currency: "Currency",
  suburb: "Suburb",
  city: "City",
  price: "Price",
  bedrooms: "Bedrooms",
  bathrooms: "Bathrooms",
  parking: "Parking",
  landSize: "Land size",
  buildingSize: "Building size",
};

async function reviewListingEdit(
  agent: NetworkAgent,
  assignments: Array<{ field: string; value: string }>,
): Promise<WhatsAppBotReply> {
  const [session] = await db.select().from(agentNetworkSubmissionsTable).where(and(
    eq(agentNetworkSubmissionsTable.agentId, agent.id),
    eq(agentNetworkSubmissionsTable.sourceChannel, "whatsapp"),
    eq(agentNetworkSubmissionsTable.status, "editing_property"),
  )).orderBy(desc(agentNetworkSubmissionsTable.createdAt)).limit(1);
  if (!session?.propertyId) {
    return menuReply("Choose one of your listings first, then send the fields you want to update.");
  }
  const parsed = parseWhatsAppListingEdits(assignments);
  if (!parsed.ok) {
    return buttonsReply(`${parsed.error}\n\nExample: UPDATE price=275000; landSize=1000; suburb=Avondale`, [
      { id: `qp:edit_cancel:${session.id}`, title: "Cancel edit" },
      { id: "qp:menu", title: "Main menu" },
    ]);
  }
  const listing = await getAgentListing(agent.id, session.propertyId);
  if (!listing) {
    await db.update(agentNetworkSubmissionsTable).set({ status: "cancelled", updatedAt: new Date() })
      .where(eq(agentNetworkSubmissionsTable.id, session.id));
    return menuReply("That listing is no longer on your agent profile. No changes were saved.");
  }

  const fields = Object.entries(parsed.changes) as Array<[keyof WhatsAppListingEdit, string | number]>;
  const reviewLines = fields.map(([field, value]) =>
    `${EDIT_FIELD_LABELS[field]}: ${formatWhatsAppListingEditValue(listing[field] as string | number | null).slice(0, 60)} → ${formatWhatsAppListingEditValue(value).slice(0, 60)}`);
  const extraction: AgentNetworkExtraction = {
    items: [{
      intent: "property",
      confidence: 1,
      property: parsed.changes as Record<string, unknown>,
      reviewStatus: "needs_review",
    }],
  };
  await db.update(agentNetworkSubmissionsTable).set({
    sourceText: assignments.map(({ field, value }) => `${field}=${value}`).join("; "),
    extraction,
    status: "edit_review",
    updatedAt: new Date(),
  }).where(and(
    eq(agentNetworkSubmissionsTable.id, session.id),
    eq(agentNetworkSubmissionsTable.agentId, agent.id),
    eq(agentNetworkSubmissionsTable.status, "editing_property"),
  ));

  return buttonsReply(
    `Review changes for ${listing.reference} — ${listing.title}\n${reviewLines.join("\n")}\n\nNothing has been saved yet.`,
    [
      { id: `qp:edit_apply:${session.id}`, title: "Apply changes" },
      { id: `qp:edit_cancel:${session.id}`, title: "Discard changes" },
      { id: "qp:menu", title: "Main menu" },
    ],
  );
}

async function cancelListingEdit(agentId: number, submissionId?: number): Promise<boolean> {
  const [cancelled] = await db.update(agentNetworkSubmissionsTable).set({
    status: "cancelled",
    updatedAt: new Date(),
  }).where(and(
    eq(agentNetworkSubmissionsTable.agentId, agentId),
    eq(agentNetworkSubmissionsTable.sourceChannel, "whatsapp"),
    inArray(agentNetworkSubmissionsTable.status, ["editing_property", "edit_review"]),
    ...(submissionId ? [eq(agentNetworkSubmissionsTable.id, submissionId)] : []),
  )).returning({ id: agentNetworkSubmissionsTable.id });
  return Boolean(cancelled);
}

async function applyListingEdit(agent: NetworkAgent, submissionId: number): Promise<WhatsAppBotReply> {
  const [session] = await db.select().from(agentNetworkSubmissionsTable).where(and(
    eq(agentNetworkSubmissionsTable.id, submissionId),
    eq(agentNetworkSubmissionsTable.agentId, agent.id),
    eq(agentNetworkSubmissionsTable.sourceChannel, "whatsapp"),
    eq(agentNetworkSubmissionsTable.status, "edit_review"),
  )).limit(1);
  const changes = session?.extraction?.items[0]?.property as WhatsAppListingEdit | undefined;
  if (!session?.propertyId || !changes || !Object.keys(changes).length) {
    return menuReply("That edit is no longer waiting for confirmation. No changes were saved.");
  }

  const result = await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(propertiesTable).where(and(
      eq(propertiesTable.id, session.propertyId!),
      eq(propertiesTable.agentId, agent.id),
    )).for("update").limit(1);
    if (!existing) return null;
    const updatedAt = new Date();
    const [updated] = await tx.update(propertiesTable).set({
      ...changes,
      updatedAt,
    }).where(and(
      eq(propertiesTable.id, existing.id),
      eq(propertiesTable.agentId, agent.id),
    )).returning();
    if (!updated) return null;
    if (changes.price != null && changes.price !== existing.price) {
      await tx.insert(priceHistoryTable).values({
        propertyId: existing.id,
        price: changes.price,
        previousPrice: existing.price,
        changedBy: agent.name,
      });
    }
    await tx.update(agentNetworkSubmissionsTable).set({
      status: "confirmed",
      confirmedAt: updatedAt,
      updatedAt,
    }).where(eq(agentNetworkSubmissionsTable.id, session.id));
    return { existing, updated };
  });

  if (!result) {
    await cancelListingEdit(agent.id, session.id);
    return menuReply("That listing is no longer on your agent profile. No changes were saved.");
  }

  let syncWarning = "";
  if (isPublicProperty(result.updated) || isPublicProperty(result.existing)) {
    try {
      await syncPropertyToProduction(result.updated);
    } catch {
      syncWarning = " The changes were saved, but the live marketplace may take longer to update.";
    }
  }
  await logAudit("edited", "property", result.updated.id, `Updated ${result.updated.reference} via WhatsApp`, agent.id, agent.name);
  return buttonsReply(`Updated ${result.updated.reference}.${syncWarning}`, [
    { id: "qp:manage", title: "Edit/Remove" },
    { id: "qp:network", title: "Requests/Matches" },
    { id: "qp:menu", title: "Main menu" },
  ]);
}

async function recentAgentNetworkMatches(agentId: number, limit = 4) {
  return db.select({
    reference: propertiesTable.reference,
    title: propertiesTable.title,
    propertyType: agentNetworkRequirementsTable.propertyType,
    areas: agentNetworkRequirementsTable.areas,
    bedroomsMin: agentNetworkRequirementsTable.bedroomsMin,
    matchPercent: agentNetworkMatchesTable.matchPercent,
    status: agentNetworkMatchesTable.status,
    listingAgentId: agentNetworkMatchesTable.listingAgentId,
  }).from(agentNetworkMatchesTable)
    .innerJoin(propertiesTable, eq(propertiesTable.id, agentNetworkMatchesTable.propertyId))
    .innerJoin(agentNetworkRequirementsTable, eq(agentNetworkRequirementsTable.id, agentNetworkMatchesTable.requirementId))
    .where(or(
      eq(agentNetworkMatchesTable.listingAgentId, agentId),
      eq(agentNetworkMatchesTable.buyerAgentId, agentId),
    ))
    .orderBy(desc(agentNetworkMatchesTable.updatedAt))
    .limit(limit);
}

function matchSummaryLines(matches: Awaited<ReturnType<typeof recentAgentNetworkMatches>>, agentId: number): string[] {
  return matches.length
    ? matches.map((match) => {
      const subject = match.listingAgentId === agentId
        ? `${match.reference} — ${match.title}`
        : [
          match.propertyType || "Buyer need",
          match.areas.length ? `in ${match.areas.slice(0, 3).join(", ")}` : "",
          match.bedroomsMin ? `${match.bedroomsMin}+ beds` : "",
        ].filter(Boolean).join(" · ");
      return `• ${subject} · ${match.matchPercent}% match · ${match.status}`.slice(0, 100);
    })
    : ["No Agent Network matches yet."];
}

async function networkMatchesReply(agent: NetworkAgent): Promise<WhatsAppBotReply> {
  const matches = await recentAgentNetworkMatches(agent.id);
  return buttonsReply(
    `Your latest Agent Network matches\n\n${matchSummaryLines(matches, agent.id).join("\n")}\n\nContact details are not shown here.`,
    [
      { id: "qp:network", title: "Requests/Matches" },
      { id: "qp:manage", title: "Edit/Remove" },
      { id: "qp:menu", title: "Main menu" },
    ],
  );
}

async function requestsAndMatchesReply(agent: NetworkAgent): Promise<WhatsAppBotReply> {
  const requests = await db.select({
    id: collaborationMatchRequestsTable.id,
    reference: propertiesTable.reference,
    title: propertiesTable.title,
    requesterId: collaborationMatchRequestsTable.requesterId,
    ownerId: collaborationMatchRequestsTable.propertyOwnerId,
    status: collaborationMatchRequestsTable.status,
    createdAt: collaborationMatchRequestsTable.createdAt,
  }).from(collaborationMatchRequestsTable)
    .innerJoin(propertiesTable, eq(propertiesTable.id, collaborationMatchRequestsTable.propertyId))
    .where(or(
      eq(collaborationMatchRequestsTable.requesterId, agent.id),
      eq(collaborationMatchRequestsTable.propertyOwnerId, agent.id),
    ))
    .orderBy(desc(collaborationMatchRequestsTable.createdAt))
    .limit(8);

  const rows = requests.map((request) => {
    const direction = request.requesterId === agent.id ? "Sent" : "Received";
    const cancelHint = request.requesterId === agent.id && request.status === "pending" ? " · tap to cancel" : "";
    return {
      id: `qp:collab_request:${request.id}`,
      title: request.reference.slice(0, 24),
      description: `${direction} · ${request.status}${cancelHint} · ${request.title}`.slice(0, 72),
    };
  });
  rows.push({
    id: "qp:network_matches",
    title: "Agent Network matches",
    description: "View your latest matches",
  });
  rows.push({
    id: "qp:menu",
    title: "Main menu",
    description: "Return to QuickProp options",
  });

  return {
    kind: "list",
    body: [
      "Your latest collaboration requests and matches.",
      requests.length
        ? "Select a request to review it. You can cancel a request you sent while it is pending."
        : "No collaboration requests yet.",
      "Contact details are not shown here.",
    ].join("\n\n"),
    buttonText: "View requests",
    sections: [{ title: "Recent requests", rows }],
  };
}

async function collaborationRequestReply(agent: NetworkAgent, requestId: number): Promise<WhatsAppBotReply> {
  const [request] = await db.select({
    id: collaborationMatchRequestsTable.id,
    reference: propertiesTable.reference,
    title: propertiesTable.title,
    requesterId: collaborationMatchRequestsTable.requesterId,
    ownerId: collaborationMatchRequestsTable.propertyOwnerId,
    status: collaborationMatchRequestsTable.status,
  }).from(collaborationMatchRequestsTable)
    .innerJoin(propertiesTable, eq(propertiesTable.id, collaborationMatchRequestsTable.propertyId))
    .where(and(
      eq(collaborationMatchRequestsTable.id, requestId),
      or(
        eq(collaborationMatchRequestsTable.requesterId, agent.id),
        eq(collaborationMatchRequestsTable.propertyOwnerId, agent.id),
      ),
    ))
    .limit(1);
  if (!request) return menuReply("I couldn’t find that request on your agent profile.");

  const sent = request.requesterId === agent.id;
  const canCancel = request.status === "pending" && collaborationRequestUpdateRole({
    userId: agent.id,
    requesterId: request.requesterId,
    propertyOwnerId: request.ownerId,
    nextStatus: "cancelled",
  }) === "requester";
  return buttonsReply(
    `${sent ? "You sent" : "You received"} a collaboration request for ${request.reference} — ${request.title}.\nStatus: ${request.status}.${canCancel ? " You can cancel it while it is pending." : ""}`,
    [
      ...(canCancel ? [{ id: `qp:collab_cancel:${request.id}`, title: "Cancel request" }] : []),
      { id: "qp:network", title: "Back to requests" },
      { id: "qp:menu", title: "Main menu" },
    ],
  );
}

async function cancelCollaborationRequest(agent: NetworkAgent, requestId: number): Promise<WhatsAppBotReply> {
  const result = await db.transaction(async (tx) => {
    const [request] = await tx.select({
      id: collaborationMatchRequestsTable.id,
      reference: propertiesTable.reference,
      requesterId: collaborationMatchRequestsTable.requesterId,
      ownerId: collaborationMatchRequestsTable.propertyOwnerId,
      status: collaborationMatchRequestsTable.status,
    }).from(collaborationMatchRequestsTable)
      .innerJoin(propertiesTable, eq(propertiesTable.id, collaborationMatchRequestsTable.propertyId))
      .where(and(
        eq(collaborationMatchRequestsTable.id, requestId),
        eq(collaborationMatchRequestsTable.requesterId, agent.id),
        eq(collaborationMatchRequestsTable.status, "pending"),
      ))
      .for("update")
      .limit(1);
    if (!request || request.status !== "pending" || collaborationRequestUpdateRole({
      userId: agent.id,
      requesterId: request.requesterId,
      propertyOwnerId: request.ownerId,
      nextStatus: "cancelled",
    }) !== "requester") return null;
    const [updated] = await tx.update(collaborationMatchRequestsTable).set({
      status: "cancelled",
      respondedAt: new Date(),
      updatedAt: new Date(),
    }).where(and(
      eq(collaborationMatchRequestsTable.id, request.id),
      eq(collaborationMatchRequestsTable.requesterId, agent.id),
      eq(collaborationMatchRequestsTable.status, "pending"),
    )).returning({ id: collaborationMatchRequestsTable.id });
    return updated ? request : null;
  });
  if (!result) {
    return buttonsReply(
      "That request is no longer pending, or it wasn’t sent from your agent profile. No change was made.",
      [
        { id: "qp:network", title: "Requests/Matches" },
        { id: "qp:menu", title: "Main menu" },
      ],
    );
  }
  await logAudit(
    "cancelled",
    "collaboration_request",
    requestId,
    `Cancelled outgoing collaboration request for ${result.reference} via WhatsApp`,
    agent.id,
    agent.name,
  );
  return buttonsReply(`Your collaboration request for ${result.reference} was cancelled. You can send a new request from the listing.`, [
    { id: "qp:network", title: "Requests/Matches" },
    { id: "qp:search_again", title: "New Search" },
    { id: "qp:menu", title: "Main menu" },
  ]);
}

function listingDetailsBody(listing: NonNullable<Awaited<ReturnType<typeof getAgentListing>>>): string {
  const price = listing.price > 0 ? `${listing.currency || "USD"} ${listing.price.toLocaleString()}` : "Price not set";
  const location = [listing.suburb, listing.city].filter(Boolean).join(", ");
  return [
    `${listing.reference} — ${listing.title}`,
    `${listing.propertyType} for ${listing.listingType}`,
    `Price: ${price}`,
    location ? `Location: ${location}` : "",
    listing.bedrooms ? `Bedrooms: ${listing.bedrooms}` : "",
    listing.bathrooms ? `Bathrooms: ${listing.bathrooms}` : "",
    `Status: ${listing.availabilityStatus}`,
    listing.description ? listing.description.slice(0, 500) : "",
  ].filter(Boolean).join("\n");
}

async function listingDetailReply(
  agentId: number,
  listingId: number,
  mode: "view" | "remove",
): Promise<WhatsAppBotReply> {
  const listing = await getAgentListing(agentId, listingId);
  if (!listing) return menuReply("I couldn’t find that listing on your agent profile.");
  if (mode === "remove") {
    if (!canWithdrawListing(listing)) return menuReply("That listing is no longer active, so it cannot be removed from the active listings.");
    return buttonsReply(
      `${listingDetailsBody(listing)}\n\nConfirm withdrawal. This removes it from active marketplace visibility; it does not permanently delete the record.`,
      [
        { id: `qp:remove_confirm:${listing.id}`, title: "Confirm removal" },
        { id: "qp:remove", title: "Choose another" },
        { id: "qp:menu", title: "Cancel" },
      ],
    );
  }
  const buttons = canWithdrawListing(listing)
    ? [
      { id: `qp:remove_select:${listing.id}`, title: "Remove listing" },
      { id: "qp:view", title: "Back to listings" },
      { id: "qp:menu", title: "Main menu" },
    ]
    : [
      { id: "qp:view", title: "Back to listings" },
      { id: "qp:add", title: "Add listing" },
      { id: "qp:menu", title: "Main menu" },
    ];
  return buttonsReply(listingDetailsBody(listing), buttons);
}

async function withdrawAgentListing(agent: NetworkAgent, listingId: number): Promise<WhatsAppBotReply> {
  const result = await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(propertiesTable).where(and(
      eq(propertiesTable.id, listingId),
      eq(propertiesTable.agentId, agent.id),
    )).for("update").limit(1);
    if (!existing) return { kind: "not_found" as const };
    if (!canWithdrawListing(existing)) return { kind: "inactive" as const };
    const [updated] = await tx.update(propertiesTable).set({
      availabilityStatus: "withdrawn",
      pipelineStage: "archived",
      freshnessStatus: "inactive",
      nextConfirmationAt: null,
      updatedAt: new Date(),
    }).where(and(
      eq(propertiesTable.id, listingId),
      eq(propertiesTable.agentId, agent.id),
    )).returning();
    return { kind: "withdrawn" as const, existing, updated };
  });
  if (result.kind === "not_found") return menuReply("I couldn’t find that listing on your agent profile.");
  if (result.kind === "inactive") return menuReply("That listing is no longer active and was not changed.");

  let syncWarning = "";
  if (isPublicProperty(result.existing)) {
    try {
      await syncPropertyToProduction(result.updated);
    } catch {
      syncWarning = " The withdrawal was saved, but the live marketplace may take longer to update.";
    }
  }
  await logAudit(
    "edited",
    "property",
    listingId,
    `Withdrawn ${result.updated.reference} from active listings via WhatsApp`,
    agent.id,
    agent.name,
  );
  return buttonsReply(`Listing ${result.updated.reference} was withdrawn from active listings. It was not permanently deleted.${syncWarning}`, [
    { id: "qp:view", title: "View listings" },
    { id: "qp:add", title: "Add listing" },
    { id: "qp:menu", title: "Main menu" },
  ]);
}

async function handleCommand(agent: NetworkAgent, command: WhatsAppCommand): Promise<WhatsAppBotReply> {
  if (command.kind === "help") return mainMenuReply(agent);
  if (command.kind === "add_listing") return addListingReply();
  if (command.kind === "manage_listings") return manageListingsReply();
  if (command.kind === "view_requests_matches") return requestsAndMatchesReply(agent);
  if (command.kind === "view_network_matches") return networkMatchesReply(agent);
  if (command.kind === "collaboration_request") return collaborationRequestReply(agent, command.requestId);
  if (command.kind === "cancel_collaboration_request") return cancelCollaborationRequest(agent, command.requestId);
  if (command.kind === "edit_listing") return listingSelectionReply(agent.id, command.page, "edit");
  if (command.kind === "edit_select") return startListingEdit(agent, command.listingId);
  if (command.kind === "edit_apply") return applyListingEdit(agent, command.submissionId);
  if (command.kind === "edit_cancel") {
    const cancelled = await cancelListingEdit(agent.id, command.submissionId);
    return menuReply(cancelled ? "Edit cancelled. No listing changes were saved." : "That edit is no longer waiting. No changes were made.");
  }
  if (command.kind === "update_listing") return reviewListingEdit(agent, command.assignments);
  if (command.kind === "expand_search") return expandSearchReply();
  if (command.kind === "search_again") return newSearchReply();
  if (command.kind === "request_collaboration") {
    return requestCollaborationReply(agent, command.propertyId);
  }
  if (command.kind === "view_listings") return listingSelectionReply(agent.id, command.page, "view");
  if (command.kind === "remove_listing") return listingSelectionReply(agent.id, command.page, "remove");
  if (command.kind === "view_listing") return listingDetailReply(agent.id, command.listingId, "view");
  if (command.kind === "choose_listing_for_removal") {
    return listingDetailReply(agent.id, command.listingId, "remove");
  }
  if (command.kind === "confirm_remove_listing") return withdrawAgentListing(agent, command.listingId);

  if (command.kind === "review_item" || command.kind === "review_page" || command.kind === "review_more"
    || command.kind === "edit_item" || command.kind === "cancel_pending") {
    const submission = await pendingSubmission(agent.id, command.submissionId);
    if (!submission) return menuReply("There are no items waiting for review. Send a new listing or buyer request to start.");
    const extraction = submission.extraction as AgentNetworkExtraction | null;
    if (command.kind === "review_page") return previewReply(extraction, command.page, undefined, submission.id);
    if (command.kind === "review_item") {
      const item = extraction?.items[command.itemNumber - 1];
      return item
        ? reviewItemReply(item, command.itemNumber, submission.id)
        : menuReply("That item is no longer waiting for review. Choose View listings to check saved listings, or send a new item.");
    }
    if (command.kind === "review_more") {
      const item = extraction?.items[command.itemNumber - 1];
      return item
        ? moreReviewOptionsReply(item, command.itemNumber, submission.id)
        : menuReply("That item is no longer waiting for review. Choose View listings to check saved listings, or send a new item.");
    }
    if (command.kind === "edit_item") {
      const item = extraction?.items[command.itemNumber - 1];
      if (!item) return menuReply("That item is no longer waiting for review. Choose View listings to check saved listings, or send a new item.");
      if (item.intent === "unknown") {
        return buttonsReply(
          "I couldn’t identify this as a listing or buyer request. Nothing was saved. Resend it as text or an attachment starting with “Listing:” or “Buyer requirement:”.",
          [
            { id: "qp:add", title: "Resend details" },
            { id: `qp:review_page:${submission.id}:1`, title: "Review items" },
            { id: "qp:menu", title: "Main menu" },
          ],
        );
      }
      return buttonsReply(
        `Type the fields to correct, for example: UPDATE ${command.itemNumber} price=275000; suburb=Avondale. Values such as prices, locations, and descriptions need text entry.`,
        [
          { id: `qp:review:${submission.id}:${command.itemNumber}`, title: "Back to item" },
          { id: `qp:review_page:${submission.id}:1`, title: "Review items" },
          { id: "qp:menu", title: "Main menu" },
        ],
      );
    }
    const cancelled = await cancelAgentNetworkSubmissionForAgent(agent, submission.id);
    return menuReply(cancelled ? "Pending items cancelled. No additional items were saved or shared." : "There are no pending items to cancel. Send a new listing or buyer request to start.");
  }

  const submission = await pendingSubmission(agent.id, command.kind === "confirm" ? command.submissionId : undefined);
  if (command.kind === "cancel") {
    const editCancelled = await cancelListingEdit(agent.id);
    if (editCancelled) return menuReply("Edit cancelled. No listing changes were saved.");
    if (!submission) return menuReply("There are no pending items to cancel. Send a new listing or buyer request to start.");
    const cancelled = await cancelAgentNetworkSubmissionForAgent(agent, submission.id);
    return menuReply(cancelled ? "Pending items cancelled. No additional items were saved or shared." : "There are no pending items to cancel. Send a new listing or buyer request to start.");
  }
  if (!submission) return menuReply("There are no pending items. Send a listing or buyer request to start a new review.");
  const extraction = submission.extraction as AgentNetworkExtraction | null;
  if (command.kind === "list") return previewReply(extraction, command.page, undefined, submission.id);
  if (command.kind === "update") {
    const updated = await updatePendingItem(agent.id, submission.id, command.itemNumber, command.assignments);
    return previewReply(updated, Math.floor((command.itemNumber - 1) / PAGE_SIZE) + 1, undefined, submission.id);
  }
  const itemIndex = command.itemNumber - 1;
  const item = extraction?.items[itemIndex];
  if (!item || item.reviewStatus !== "needs_review") {
    return menuReply("That item is no longer waiting for review. Choose View listings to check saved listings, or send a new item.");
  }
  if (item.intent !== "property" && item.intent !== "buyer_requirement") {
    return menuReply(`I need more detail before saving item ${command.itemNumber}. ${item.clarificationQuestion ?? "Resend it starting with Listing: or Buyer requirement:"}`);
  }
  try {
    const result = await confirmAgentNetworkSubmissionForAgent(agent, submission.id, {
      itemIndex,
      recordType: item.intent,
      data: itemData(item),
      shareWithNetwork: item.intent === "property" && command.shareWithNetwork,
    });
    if (result.recordType === "property") {
      const status = command.shareWithNetwork
        ? "It is shared for Agent Network matching only; it is not public."
        : "It is private and has not been shared for matching or made public.";
      return buttonsReply(`Listing saved as a draft. ${status}`, [
        { id: `qp:review_page:${submission.id}:1`, title: "Review remaining" },
        { id: "qp:add", title: "Add listing" },
        { id: "qp:menu", title: "Main menu" },
      ]);
    }
    return buttonsReply(`Buyer request saved privately on your profile. It is not public.\n${formatMatches(result)}`, [
      { id: `qp:review_page:${submission.id}:1`, title: "Review remaining" },
      { id: "qp:view", title: "View listings" },
      { id: "qp:menu", title: "Main menu" },
    ]);
  } catch (error) {
    if (error instanceof AgentNetworkConfirmationError) {
      const editTitle = item.intent === "property" ? "Edit this listing" : "Edit requirement";
      return buttonsReply(`${error.message}\nNo new changes were saved. Choose “${editTitle}” to correct details, then review again.`, [
        { id: `qp:edit:${submission.id}:${command.itemNumber}`, title: editTitle },
        { id: `qp:review:${submission.id}:${command.itemNumber}`, title: "Review item" },
        { id: "qp:menu", title: "Main menu" },
      ]);
    }
    throw error;
  }
}

export async function processWhatsAppAgentMessage(
  message: WhatsAppIncomingMessage,
  phoneNumberId: string,
): Promise<{ reply?: WhatsAppBotResponse; submissionId?: number }> {
  const sender = message.from;
  if (!sender) return {};
  const agent = await findActiveNetworkAgentByWhatsAppPhone(sender);
  if (!agent) {
    return {
      reply: { kind: "text", body: "This WhatsApp number is not linked to one active QuickProp agent profile. Ask your agency administrator to update your profile number." },
    };
  }
  const text = getWhatsAppMessageText(message);
  const command = parseWhatsAppCommand(text);
  if (command) return { reply: await handleCommand(agent, command) };
  try {
    const result = await createWhatsAppSubmission(agent, message, phoneNumberId, text);
    return { reply: result.reply, submissionId: result.submissionId || undefined };
  } catch (error) {
    if (error instanceof AttachmentSetupError) {
      return {
        reply: menuReply("I received the attachment, but secure media reading is not set up yet, so I couldn’t review it. Nothing was saved. Text messages can be reviewed now; ask your administrator to finish Meta media setup before sending files or voice notes."),
      };
    }
    if (error instanceof AttachmentReadError) {
      return { reply: menuReply(`${error.message} Nothing was saved. Please resend the attachment or send its details as text.`) };
    }
    throw error;
  }
}

export async function replyForSavedWhatsAppSubmission(
  message: WhatsAppIncomingMessage,
  submissionId: number,
): Promise<{ reply: WhatsAppBotReply; submissionId: number } | null> {
  if (!message.from) return null;
  const agent = await findActiveNetworkAgentByWhatsAppPhone(message.from);
  if (!agent) return null;
  const [submission] = await db.select().from(agentNetworkSubmissionsTable)
    .where(and(
      eq(agentNetworkSubmissionsTable.id, submissionId),
      eq(agentNetworkSubmissionsTable.agentId, agent.id),
      eq(agentNetworkSubmissionsTable.sourceChannel, "whatsapp"),
    ));
  if (!submission) return null;
  return {
    submissionId,
    reply: previewReply(submission.extraction as AgentNetworkExtraction | null, 1, undefined, submissionId),
  };
}
