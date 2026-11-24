import path from "node:path";
import { ReplitConnectors } from "@replit/connectors-sdk";
import { storePrivateUploadForAgent } from "../routes/storage";
import type { WhatsAppBotReply, WhatsAppBotResponse, WhatsAppIncomingMessage, WhatsAppMediaPayload } from "./agent-network-whatsapp";

const connectors = new ReplitConnectors();
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

type MediaKind = "image" | "document" | "audio";
type SupportedMedia = { extension: string; contentType: string };

export class AttachmentSetupError extends Error {}
export class AttachmentReadError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function apiVersion(): string {
  const configured = process.env.WHATSAPP_API_VERSION;
  return configured && /^v\d+\.\d+$/.test(configured) ? configured : "v27.0";
}

function supportedMedia(kind: MediaKind, mimeValue: string | undefined): SupportedMedia | null {
  const mime = (mimeValue ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const map: Record<string, SupportedMedia> = {
    "image/jpeg": { extension: "jpg", contentType: "image/jpeg" },
    "image/jpg": { extension: "jpg", contentType: "image/jpeg" },
    "image/png": { extension: "png", contentType: "image/png" },
    "application/pdf": { extension: "pdf", contentType: "application/pdf" },
    "text/plain": { extension: "txt", contentType: "text/plain" },
    "text/csv": { extension: "csv", contentType: "text/csv" },
    "application/csv": { extension: "csv", contentType: "text/csv" },
    "application/vnd.ms-excel": { extension: "xls", contentType: "application/vnd.ms-excel" },
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
      extension: "xlsx",
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    },
    "audio/aac": { extension: "aac", contentType: "audio/aac" },
    "audio/mp4": { extension: "m4a", contentType: "audio/mp4" },
    "audio/mpeg": { extension: "mp3", contentType: "audio/mpeg" },
    "audio/ogg": { extension: "ogg", contentType: "audio/ogg" },
    "audio/wav": { extension: "wav", contentType: "audio/wav" },
    "audio/x-wav": { extension: "wav", contentType: "audio/wav" },
    "audio/webm": { extension: "webm", contentType: "audio/webm" },
  };
  const match = map[mime];
  if (!match) return null;
  if (kind === "image" && !match.contentType.startsWith("image/")) return null;
  if (kind === "audio" && !match.contentType.startsWith("audio/")) return null;
  if (kind === "document" && match.contentType.startsWith("audio/")) return null;
  return match;
}

export function mediaFromWhatsAppMessage(message: WhatsAppIncomingMessage): {
  kind: MediaKind;
  payload: WhatsAppMediaPayload;
} | null {
  if (message.image) return { kind: "image", payload: message.image };
  if (message.document) return { kind: "document", payload: message.document };
  if (message.audio) return { kind: "audio", payload: message.audio };
  return null;
}

function mediaUrlIsAllowed(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:"
      && (url.hostname === "lookaside.fbsbx.com" || url.hostname.endsWith(".lookaside.fbsbx.com"));
  } catch {
    return false;
  }
}

async function readBodyWithLimit(response: globalThis.Response, maximum: number): Promise<Buffer> {
  if (!response.body) throw new AttachmentReadError("The attachment download was empty.");
  const contentLength = Number(response.headers.get("content-length") ?? 0);
  if (contentLength > maximum) throw new AttachmentReadError("The attachment exceeds the 25 MB limit.");
  const reader = response.body.getReader();
  const parts: Buffer[] = [];
  let total = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    const bytes = Buffer.from(chunk.value);
    total += bytes.byteLength;
    if (total > maximum) {
      await reader.cancel();
      throw new AttachmentReadError("The attachment exceeds the 25 MB limit.");
    }
    parts.push(bytes);
  }
  return Buffer.concat(parts, total);
}

export async function downloadWhatsAppAttachment(
  kind: MediaKind,
  media: WhatsAppMediaPayload,
  phoneNumberId: string,
): Promise<{ bytes: Buffer; fileName: string; contentType: string }> {
  const token = process.env.WHATSAPP_MEDIA_ACCESS_TOKEN;
  if (!token) throw new AttachmentSetupError("Attachment reading is not configured yet.");
  const mediaType = supportedMedia(kind, media.mime_type);
  if (!mediaType) {
    throw new AttachmentReadError("That file type is not supported. Send a JPEG, PDF, spreadsheet, text file, or voice note.");
  }

  let url = media.url;
  if (!url && media.id) {
    const metadata = await connectors.proxy(
      "whatsapp-business",
      `/${apiVersion()}/${encodeURIComponent(media.id)}?phone_number_id=${encodeURIComponent(phoneNumberId)}`,
      { method: "GET" },
    );
    if (!metadata.ok) throw new AttachmentReadError("Meta could not provide the attachment URL.");
    const data: unknown = await metadata.json();
    url = isRecord(data) && typeof data.url === "string" ? data.url : undefined;
  }
  if (!url || !mediaUrlIsAllowed(url)) {
    throw new AttachmentReadError("Meta returned an invalid attachment URL.");
  }

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new AttachmentReadError("The attachment could not be downloaded. Please resend it.");
  const bytes = await readBodyWithLimit(response, MAX_UPLOAD_BYTES);
  if (!bytes.byteLength) throw new AttachmentReadError("The attachment was empty.");

  const suppliedName = typeof media.filename === "string" ? path.basename(media.filename) : "";
  const safeStem = suppliedName
    ? suppliedName.replace(/\.[^.]*$/, "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 60)
    : "";
  const fileName = `${safeStem || (kind === "audio" ? "voice-note" : "whatsapp-attachment")}.${mediaType.extension}`;
  return { bytes, fileName, contentType: mediaType.contentType };
}

export function buildWhatsAppMessagePayload(recipient: string, reply: WhatsAppBotReply): Record<string, unknown> {
  if (reply.kind === "text") {
    return {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: recipient,
      type: "text",
      text: { preview_url: false, body: reply.body.slice(0, 4000) },
    };
  }
  if (reply.kind === "image") {
    return {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: recipient,
      type: "image",
      image: {
        link: reply.imageUrl,
        caption: reply.body.slice(0, 1024),
      },
    };
  }
  if (reply.kind === "buttons") {
    if (reply.buttons.length < 1 || reply.buttons.length > 3) {
      throw new Error("WhatsApp reply messages must contain between one and three buttons.");
    }
    return {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: recipient,
      type: "interactive",
      interactive: {
        type: "button",
        ...(reply.imageUrl
          ? { header: { type: "image", image: { link: reply.imageUrl } } }
          : {}),
        body: { text: reply.body.slice(0, 1024) },
        ...(reply.footer ? { footer: { text: reply.footer.slice(0, 60) } } : {}),
        action: {
          buttons: reply.buttons.map((button) => ({
            type: "reply",
            reply: { id: button.id.slice(0, 256), title: button.title.slice(0, 20) },
          })),
        },
      },
    };
  }
  const rows = reply.sections.flatMap((section) => section.rows);
  if (!rows.length || rows.length > 10) {
    throw new Error("WhatsApp list messages must contain between one and ten rows.");
  }
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: recipient,
    type: "interactive",
    interactive: {
      type: "list",
      body: { text: reply.body.slice(0, 1024) },
      ...(reply.footer ? { footer: { text: reply.footer.slice(0, 60) } } : {}),
      action: {
        button: reply.buttonText.slice(0, 20),
        sections: reply.sections.map((section) => ({
          title: section.title.slice(0, 24),
          rows: section.rows.map((row) => ({
            id: row.id.slice(0, 200),
            title: row.title.slice(0, 24),
            ...(row.description ? { description: row.description.slice(0, 72) } : {}),
          })),
        })),
      },
    },
  };
}

export async function sendWhatsAppReply(
  phoneNumberId: string,
  recipient: string,
  reply: WhatsAppBotResponse,
): Promise<void> {
  if (reply.kind === "sequence") {
    for (const message of reply.replies) {
      await sendWhatsAppReply(phoneNumberId, recipient, message);
    }
    return;
  }
  try {
    await sendSingleWhatsAppReply(phoneNumberId, recipient, reply);
  } catch (error) {
    if (reply.kind === "image") {
      await sendSingleWhatsAppReply(phoneNumberId, recipient, {
        kind: "text",
        body: `${reply.body}\nPhoto unavailable`,
      });
      return;
    }
    if (reply.kind === "buttons" && reply.imageUrl) {
      const { imageUrl: _imageUrl, ...withoutImage } = reply;
      await sendSingleWhatsAppReply(phoneNumberId, recipient, {
        ...withoutImage,
        body: `${reply.body}\nPhoto unavailable`,
      });
      return;
    }
    throw error;
  }
}

async function sendSingleWhatsAppReply(
  phoneNumberId: string,
  recipient: string,
  reply: WhatsAppBotReply,
): Promise<void> {
  const response = await connectors.proxy(
    "whatsapp-business",
    `/${apiVersion()}/${encodeURIComponent(phoneNumberId)}/messages`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildWhatsAppMessagePayload(recipient, reply)),
    },
  );
  if (!response.ok) throw new Error(`WhatsApp message delivery failed (${response.status}).`);
}

export async function sendWhatsAppText(phoneNumberId: string, recipient: string, body: string): Promise<void> {
  return sendWhatsAppReply(phoneNumberId, recipient, { kind: "text", body });
}
