import { and, count, desc, eq, gte } from "drizzle-orm";
import {
  agentNetworkSubmissionsTable,
  db,
  type AgentNetworkAttachment,
  type AgentNetworkExtraction,
} from "@workspace/db";
import {
  AgentNetworkConfirmationError,
  cancelAgentNetworkSubmissionForAgent,
  confirmAgentNetworkSubmissionForAgent,
  findActiveNetworkAgentByWhatsAppPhone,
} from "../routes/agent-network";
import { storePrivateUploadForAgent } from "../routes/storage";
import { extractAgentNetworkSubmission } from "./agent-network-extraction";
import {
  getWhatsAppMessageText,
  parseWhatsAppCommand,
  type WhatsAppCommand,
  type WhatsAppIncomingMessage,
} from "./agent-network-whatsapp";
import {
  AttachmentReadError,
  AttachmentSetupError,
  downloadWhatsAppAttachment,
  mediaFromWhatsAppMessage,
} from "./whatsapp-agent-media";

const MAX_EXTRACTIONS_PER_HOUR = 12;
const PAGE_SIZE = 8;
const HELP_TEXT = [
  "QuickProp Agent Network",
  "Use the WhatsApp number saved on your active QuickProp agent profile.",
  "Send a listing or buyer requirement as text, photo, PDF, spreadsheet, or voice note.",
  "I will show a review first; nothing is saved or published until you confirm.",
  "CONFIRM 1 — save the item as a private draft/requirement.",
  "CONFIRM 1 SHARE — save a property draft and opt it into Agent Network matching. This does not publish it.",
  "UPDATE 1 price=275000; suburb=Avondale — correct fields before saving.",
  "LIST 2 — show another page of extracted rows. CANCEL — discard pending items.",
].join("\n");

type NetworkAgent = NonNullable<Awaited<ReturnType<typeof findActiveNetworkAgentByWhatsAppPhone>>>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function pendingSubmission(agentId: number) {
  const [submission] = await db.select().from(agentNetworkSubmissionsTable)
    .where(and(
      eq(agentNetworkSubmissionsTable.agentId, agentId),
      eq(agentNetworkSubmissionsTable.sourceChannel, "whatsapp"),
      eq(agentNetworkSubmissionsTable.status, "needs_review"),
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
    const price = typeof data.price === "number" ? `${String(data.currency ?? "USD")} ${data.price.toLocaleString()}` : "price missing";
    const location = [data.suburb, data.city].filter((part) => typeof part === "string" && part.trim()).join(", ");
    const beds = typeof data.bedrooms === "number" ? ` · ${data.bedrooms} beds` : "";
    const features = Array.isArray(data.features) ? data.features.slice(0, 3).join(", ") : "";
    return `${number}. Listing — ${String(data.title ?? "Untitled")} · ${price}${location ? ` · ${location}` : ""}${beds}${features ? ` · ${features}` : ""}`;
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

function previewText(extraction: AgentNetworkExtraction | null, page = 1): string {
  const items = extraction?.items ?? [];
  if (!items.length) {
    return "I could not identify a listing or buyer requirement. Please resend with a short note starting “Listing:” or “Buyer requirement:”.";
  }
  const pageItems = items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (!pageItems.length) return `There are no extracted items on page ${page}.`;
  const lastPage = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  return [
    `QuickProp found ${items.length} item${items.length === 1 ? "" : "s"} (page ${page}/${lastPage}). Nothing has been saved or published.`,
    ...pageItems.map((item, index) => summaryForItem(item, (page - 1) * PAGE_SIZE + index + 1)),
    "Reply CONFIRM <number> to save a listing as a draft or a buyer requirement privately.",
    "For a property, CONFIRM <number> SHARE opts it into Agent Network matching; it does not publish it.",
    "Correct fields with UPDATE <number> field=value; field=value. Use LIST <page> for more rows, or CANCEL.",
  ].join("\n");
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
      throw new Error("That item number does not exist. Send LIST to review the pending rows.");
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
): Promise<{ submissionId: number; reply: string }> {
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
  const [recentCount] = await db.select({ count: count() })
    .from(agentNetworkSubmissionsTable)
    .where(and(
      eq(agentNetworkSubmissionsTable.agentId, agent.id),
      gte(agentNetworkSubmissionsTable.createdAt, hourAgo),
    ));
  if ((recentCount?.count ?? 0) >= MAX_EXTRACTIONS_PER_HOUR) {
    return { submissionId: 0, reply: "You have reached the AI review limit. Please try again in an hour." };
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
      reply: "I can read text, JPEG/PNG, PDF, CSV/Excel spreadsheets, and voice notes. Please send one of those formats.",
    };
  }
  if (!messageText && !files.length) {
    return { submissionId: 0, reply: "Please include listing details or buyer requirements in the message." };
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
    const [row] = await db.update(agentNetworkSubmissionsTable).set({
      extraction,
      status: "needs_review",
      updatedAt: new Date(),
    }).where(eq(agentNetworkSubmissionsTable.id, submission.id)).returning();
    return { submissionId: row.id, reply: previewText(extraction) };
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

async function handleCommand(agent: NetworkAgent, command: WhatsAppCommand): Promise<string> {
  if (command.kind === "help") return HELP_TEXT;
  const submission = await pendingSubmission(agent.id);
  if (command.kind === "cancel") {
    if (!submission) return "There are no pending WhatsApp items to cancel.";
    const cancelled = await cancelAgentNetworkSubmissionForAgent(agent, submission.id);
    return cancelled ? "Pending items cancelled. Nothing was saved or published." : "There are no pending items to cancel.";
  }
  if (!submission) return "There are no pending items. Send a listing or buyer requirement to start a new review. Send HELP for commands.";
  const extraction = submission.extraction as AgentNetworkExtraction | null;
  if (command.kind === "list") return previewText(extraction, command.page);
  if (command.kind === "update") {
    const updated = await updatePendingItem(agent.id, submission.id, command.itemNumber, command.assignments);
    return previewText(updated, Math.floor((command.itemNumber - 1) / PAGE_SIZE) + 1);
  }
  const itemIndex = command.itemNumber - 1;
  const item = extraction?.items[itemIndex];
  if (!item || item.reviewStatus !== "needs_review") {
    return "That item is not pending. Send LIST to review the current submission.";
  }
  if (item.intent !== "property" && item.intent !== "buyer_requirement") {
    return `I need more detail before saving item ${command.itemNumber}. ${item.clarificationQuestion ?? "Resend it starting with Listing: or Buyer requirement:"}`;
  }
  try {
    const result = await confirmAgentNetworkSubmissionForAgent(agent, submission.id, {
      itemIndex,
      recordType: item.intent,
      data: itemData(item),
      shareWithNetwork: item.intent === "property" && command.shareWithNetwork,
    });
    if (result.recordType === "property") {
      const sharing = command.shareWithNetwork
        ? " It is opted into Agent Network matching, but is not public."
        : " It remains a private draft.";
      return `Listing saved as a draft.${sharing}`;
    }
    return `Buyer requirement saved privately.\n${formatMatches(result)}`;
  } catch (error) {
    if (error instanceof AgentNetworkConfirmationError) return error.message;
    throw error;
  }
}

export async function processWhatsAppAgentMessage(
  message: WhatsAppIncomingMessage,
  phoneNumberId: string,
): Promise<{ reply?: string; submissionId?: number }> {
  const sender = message.from;
  if (!sender) return {};
  const agent = await findActiveNetworkAgentByWhatsAppPhone(sender);
  if (!agent) {
    return {
      reply: "This WhatsApp number is not linked to one active QuickProp agent profile. Ask your agency administrator to update your profile number.",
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
        reply: "Attachment reading is not set up yet. Text messages can be reviewed now; an administrator must finish the secure Meta media setup before I can read files or voice notes.",
      };
    }
    if (error instanceof AttachmentReadError) return { reply: error.message };
    throw error;
  }
}

export async function replyForSavedWhatsAppSubmission(
  message: WhatsAppIncomingMessage,
  submissionId: number,
): Promise<{ reply: string; submissionId: number } | null> {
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
    reply: previewText(submission.extraction as AgentNetworkExtraction | null),
  };
}
