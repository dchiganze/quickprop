import { and, eq } from "drizzle-orm";
import { Router, type IRouter, type Request, type Response } from "express";
import {
  agentNetworkWhatsAppEventsTable,
  db,
} from "@workspace/db";
import { phoneDigits } from "./auth";
import { sendWhatsAppReply } from "../lib/whatsapp-agent-media";
import {
  processWhatsAppAgentMessage,
  replyForSavedWhatsAppSubmission,
} from "../lib/whatsapp-agent-flow";
import {
  extractWhatsAppMessages,
  verifyMetaWebhookSignature,
  type WhatsAppBotReply,
  type WhatsAppIncomingMessage,
} from "../lib/agent-network-whatsapp";

const router: IRouter = Router();
const CLAIM_RECOVERY_MS = 5 * 60 * 1000;
const PROCESSING_FAILURE_REPLY: WhatsAppBotReply = {
  kind: "buttons",
  body: "I couldn’t process your message into a listing or buyer request. No listing or buyer request was created or shared. Please resend it or tap Add listing to try again. If it happens again, send HELP.",
  buttons: [
    { id: "qp:add", title: "Add listing" },
    { id: "qp:view", title: "View listings" },
    { id: "qp:menu", title: "Main menu" },
  ],
};

type MessageClaim =
  | { state: "claimed"; submissionId?: number }
  | { state: "processed" }
  | { state: "busy" };

async function claimMessage(messageId: string): Promise<MessageClaim> {
  return db.transaction(async (tx) => {
    const [created] = await tx.insert(agentNetworkWhatsAppEventsTable)
      .values({ messageId, status: "processing" })
      .onConflictDoNothing()
      .returning();
    if (created) return { state: "claimed" };

    const [existing] = await tx.select().from(agentNetworkWhatsAppEventsTable)
      .where(eq(agentNetworkWhatsAppEventsTable.messageId, messageId))
      .for("update");
    if (!existing || existing.status === "processed") return { state: "processed" };
    const isStale = Date.now() - existing.updatedAt.getTime() > CLAIM_RECOVERY_MS;
    if (existing.status === "processing" && !isStale) return { state: "busy" };

    await tx.update(agentNetworkWhatsAppEventsTable).set({
      status: "processing",
      updatedAt: new Date(),
    }).where(eq(agentNetworkWhatsAppEventsTable.messageId, messageId));
    return {
      state: "claimed",
      ...(existing.submissionId ? { submissionId: existing.submissionId } : {}),
    };
  });
}

async function finishMessage(
  messageId: string,
  status: "processing" | "processed" | "failed",
  submissionId?: number,
): Promise<void> {
  await db.update(agentNetworkWhatsAppEventsTable).set({
    status,
    ...(submissionId ? { submissionId } : {}),
    updatedAt: new Date(),
  }).where(eq(agentNetworkWhatsAppEventsTable.messageId, messageId));
}

function phoneNumberIdForMessage(payload: unknown, messageId: string): string {
  if (typeof payload !== "object" || payload === null || !("entry" in payload) || !Array.isArray(payload.entry)) {
    return "";
  }
  for (const entry of payload.entry) {
    if (typeof entry !== "object" || entry === null || !("changes" in entry) || !Array.isArray(entry.changes)) continue;
    for (const change of entry.changes) {
      if (typeof change !== "object" || change === null || !("value" in change)) continue;
      const value = change.value;
      if (typeof value !== "object" || value === null || !("messages" in value) || !Array.isArray(value.messages)) continue;
      const incomingMessages: unknown[] = value.messages;
      if (!incomingMessages.some((candidate: unknown) => (
        typeof candidate === "object" && candidate !== null && "id" in candidate && candidate.id === messageId
      ))) continue;
      if ("metadata" in value && typeof value.metadata === "object" && value.metadata !== null
        && "phone_number_id" in value.metadata && typeof value.metadata.phone_number_id === "string") {
        return value.metadata.phone_number_id;
      }
    }
  }
  return "";
}

function safeErrorDetails(error: unknown): {
  errorName: string;
  causeName?: string;
  causeCode?: string | number;
  causeStatus?: number;
  failureCode?: string;
  aiAttempts?: number;
  schemaIssues?: string[];
} {
  let root = error;
  let failureCode: string | undefined;
  let aiAttempts: number | undefined;
  let causeCode: string | number | undefined;
  let causeStatus: number | undefined;
  let schemaIssues: string[] | undefined;
  for (let depth = 0; depth < 4; depth += 1) {
    if (typeof root !== "object" || root === null) break;
    const current = root as {
      diagnosticCode?: unknown;
      attempts?: unknown;
      code?: unknown;
      status?: unknown;
      statusCode?: unknown;
      schemaIssues?: unknown;
      cause?: unknown;
    };
    if (!failureCode && typeof current.diagnosticCode === "string"
      && /^[a-z0-9_]{1,64}$/.test(current.diagnosticCode)) {
      failureCode = current.diagnosticCode;
    }
    if (aiAttempts === undefined && typeof current.attempts === "number") {
      aiAttempts = current.attempts;
    }
    if (causeCode === undefined) {
      causeCode = typeof current.code === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(current.code)
        ? current.code
        : typeof current.code === "number"
          ? current.code
          : undefined;
    }
    if (causeStatus === undefined) {
      causeStatus = typeof current.status === "number"
        ? current.status
        : typeof current.statusCode === "number"
          ? current.statusCode
          : undefined;
    }
    if (schemaIssues === undefined && Array.isArray(current.schemaIssues)) {
      schemaIssues = current.schemaIssues
        .filter((issue): issue is string => typeof issue === "string" && /^[A-Za-z0-9_.$:-]{1,120}$/.test(issue))
        .slice(0, 12);
    }
    if (current.cause === undefined) break;
    root = current.cause;
  }
  const rootDetails = typeof root === "object" && root !== null
    ? root as { name?: unknown }
    : {};
  return {
    errorName: error instanceof Error ? error.name : "UnknownError",
    ...(root !== error && typeof rootDetails.name === "string" ? { causeName: rootDetails.name } : {}),
    ...(causeCode !== undefined ? { causeCode } : {}),
    ...(causeStatus !== undefined ? { causeStatus } : {}),
    ...(failureCode ? { failureCode } : {}),
    ...(aiAttempts !== undefined ? { aiAttempts } : {}),
    ...(schemaIssues?.length ? { schemaIssues } : {}),
  };
}

async function processWebhookPayload(payload: unknown, req: Request): Promise<void> {
  const messages: WhatsAppIncomingMessage[] = extractWhatsAppMessages(payload);
  req.log.info({ messageCount: messages.length }, "WhatsApp webhook received");
  for (const message of messages) {
    const claimed = await claimMessage(message.id);
    if (claimed.state === "processed") continue;
    if (claimed.state === "busy") throw new Error("A duplicate WhatsApp event is still being processed.");
    let stage = "resolve_phone_number";
    let phoneNumberId = "";
    try {
      phoneNumberId = phoneNumberIdForMessage(payload, message.id);
      if (!phoneNumberId) {
        await finishMessage(message.id, "processed");
        continue;
      }
      stage = claimed.submissionId ? "prepare_submission_reply" : "process_message";
      const processed = claimed.submissionId
        ? await replyForSavedWhatsAppSubmission(message, claimed.submissionId)
        : await processWhatsAppAgentMessage(message, phoneNumberId);
      if (processed?.submissionId) {
        await finishMessage(message.id, "processing", processed.submissionId);
      }
      if (processed?.reply && message.from) {
        stage = "send_reply";
        await sendWhatsAppReply(phoneNumberId, phoneDigits(message.from), processed.reply);
      }
      stage = "mark_processed";
      await finishMessage(message.id, "processed", processed?.submissionId);
    } catch (error) {
      await finishMessage(message.id, "failed");
      const deliveryStatus = error instanceof Error
        ? /^WhatsApp message delivery failed \((\d{3})\)\.$/.exec(error.message)?.[1]
        : undefined;
      req.log.error({
        messageId: message.id,
        stage,
        ...safeErrorDetails(error),
        ...(deliveryStatus ? { deliveryStatus: Number(deliveryStatus) } : {}),
      }, "WhatsApp Agent Network message processing failed");
      if (stage !== "send_reply" && phoneNumberId && message.from) {
        try {
          await sendWhatsAppReply(phoneNumberId, phoneDigits(message.from), PROCESSING_FAILURE_REPLY);
          await finishMessage(message.id, "processed");
          req.log.info({ messageId: message.id, stage }, "WhatsApp processing fallback reply sent");
          continue;
        } catch (fallbackError) {
          const fallbackDeliveryStatus = fallbackError instanceof Error
            ? /^WhatsApp message delivery failed \((\d{3})\)\.$/.exec(fallbackError.message)?.[1]
            : undefined;
          req.log.error({
            messageId: message.id,
            stage: "send_fallback_reply",
            errorName: fallbackError instanceof Error ? fallbackError.name : "UnknownError",
            ...(fallbackDeliveryStatus ? { deliveryStatus: Number(fallbackDeliveryStatus) } : {}),
          }, "WhatsApp processing fallback reply failed");
        }
      }
      throw error;
    }
  }
}

router.get("/webhooks/whatsapp", (req: Request, res: Response): void => {
  const verifyToken = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
  if (!verifyToken) {
    res.status(503).send("WhatsApp webhook verification is not configured.");
    return;
  }
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  if (mode !== "subscribe" || token !== verifyToken || typeof challenge !== "string") {
    res.sendStatus(403);
    return;
  }
  res.status(200).type("text/plain").send(challenge);
});

router.post("/webhooks/whatsapp", async (req: Request, res: Response): Promise<void> => {
  const appSecret = process.env.META_APP_SECRET;
  if (!appSecret) {
    res.status(503).json({ error: "WhatsApp webhook signature verification is not configured." });
    return;
  }
  if (!Buffer.isBuffer(req.body)) {
    res.status(400).json({ error: "Expected a raw webhook request body." });
    return;
  }
  const signature = req.get("x-hub-signature-256");
  if (!verifyMetaWebhookSignature(req.body, signature, appSecret)) {
    res.sendStatus(401);
    return;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(req.body.toString("utf8"));
  } catch {
    res.status(400).json({ error: "Invalid webhook JSON." });
    return;
  }
  try {
    await processWebhookPayload(payload, req);
    res.sendStatus(200);
  } catch {
    res.status(503).json({ error: "Message processing is temporarily unavailable." });
  }
});

export default router;
