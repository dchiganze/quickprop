import { createHmac, timingSafeEqual } from "node:crypto";

export type WhatsAppMediaPayload = {
  id?: string;
  url?: string;
  mime_type?: string;
  caption?: string;
  filename?: string;
};

export type WhatsAppIncomingMessage = {
  id: string;
  from?: string;
  type: string;
  text?: { body?: string };
  image?: WhatsAppMediaPayload;
  document?: WhatsAppMediaPayload;
  audio?: WhatsAppMediaPayload & { voice?: boolean };
};

export type WhatsAppCommand =
  | { kind: "help" }
  | { kind: "cancel" }
  | { kind: "list"; page: number }
  | { kind: "confirm"; itemNumber: number; shareWithNetwork: boolean }
  | { kind: "update"; itemNumber: number; assignments: Array<{ field: string; value: string }> };

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function verifyMetaWebhookSignature(
  rawBody: Buffer,
  header: string | undefined,
  appSecret: string,
): boolean {
  if (!header || !appSecret || !/^sha256=[a-f\d]{64}$/i.test(header)) return false;
  const received = Buffer.from(header.slice("sha256=".length), "hex");
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export function extractWhatsAppMessages(payload: unknown): WhatsAppIncomingMessage[] {
  if (!isRecord(payload) || payload.object !== "whatsapp_business_account" || !Array.isArray(payload.entry)) {
    return [];
  }

  const messages: WhatsAppIncomingMessage[] = [];
  for (const entry of payload.entry) {
    if (!isRecord(entry) || !Array.isArray(entry.changes)) continue;
    for (const change of entry.changes) {
      if (!isRecord(change) || !isRecord(change.value) || !Array.isArray(change.value.messages)) continue;
      for (const candidate of change.value.messages) {
        if (!isRecord(candidate) || typeof candidate.id !== "string" || typeof candidate.type !== "string") continue;
        const message: WhatsAppIncomingMessage = {
          id: candidate.id,
          type: candidate.type,
        };
        if (typeof candidate.from === "string") message.from = candidate.from;
        if (isRecord(candidate.text) && typeof candidate.text.body === "string") {
          message.text = { body: candidate.text.body };
        }
        for (const mediaType of ["image", "document", "audio"] as const) {
          const source = candidate[mediaType];
          if (!isRecord(source)) continue;
          const media: WhatsAppMediaPayload = {};
          if (typeof source.id === "string") media.id = source.id;
          if (typeof source.url === "string") media.url = source.url;
          if (typeof source.mime_type === "string") media.mime_type = source.mime_type;
          if (typeof source.caption === "string") media.caption = source.caption;
          if (typeof source.filename === "string") media.filename = source.filename;
          if (mediaType === "image") message.image = media;
          if (mediaType === "document") message.document = media;
          if (mediaType === "audio") {
            message.audio = {
              ...media,
              ...(typeof source.voice === "boolean" ? { voice: source.voice } : {}),
            };
          }
        }
        messages.push(message);
      }
    }
  }
  return messages;
}

function parseAssignments(value: string): Array<{ field: string; value: string }> {
  return value
    .split(";")
    .map((part) => {
      const separator = part.indexOf("=");
      if (separator < 1) return null;
      const field = part.slice(0, separator).trim().toLowerCase().replace(/[\s-]+/g, "_");
      const content = part.slice(separator + 1).trim();
      return field && content ? { field, value: content } : null;
    })
    .filter((part): part is { field: string; value: string } => part !== null);
}

export function parseWhatsAppCommand(text: string): WhatsAppCommand | null {
  const value = text.trim();
  if (/^(help|start|menu|hi|hello|hey)$/i.test(value)) return { kind: "help" };
  if (/^cancel$/i.test(value)) return { kind: "cancel" };

  const list = /^list(?:\s+(\d+))?$/i.exec(value);
  if (list) {
    return {
      kind: "list",
      page: Math.max(1, Math.min(5, Number(list[1] ?? 1))),
    };
  }

  const confirm = /^confirm\s+(\d+)(?:\s+(share))?$/i.exec(value);
  if (confirm) {
    return {
      kind: "confirm",
      itemNumber: Number(confirm[1]),
      shareWithNetwork: Boolean(confirm[2]),
    };
  }

  const update = /^update\s+(\d+)\s+(.+)$/i.exec(value);
  if (update) {
    const assignments = parseAssignments(update[2]);
    if (!assignments.length) return null;
    return {
      kind: "update",
      itemNumber: Number(update[1]),
      assignments,
    };
  }
  return null;
}

export function getWhatsAppMessageText(message: WhatsAppIncomingMessage): string {
  if (message.text?.body) return message.text.body.trim();
  const media = message.image ?? message.document ?? message.audio;
  return media?.caption?.trim() ?? "";
}

