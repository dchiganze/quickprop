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
  interactive?: {
    type?: string;
    button_reply?: { id: string; title?: string };
    list_reply?: { id: string; title?: string; description?: string };
  };
  image?: WhatsAppMediaPayload;
  document?: WhatsAppMediaPayload;
  audio?: WhatsAppMediaPayload & { voice?: boolean };
};

export type WhatsAppReplyButton = { id: string; title: string };
export type WhatsAppListRow = { id: string; title: string; description?: string };
export type WhatsAppBotReply =
  | { kind: "text"; body: string }
  | { kind: "image"; body: string; imageUrl: string }
  | { kind: "buttons"; body: string; buttons: WhatsAppReplyButton[]; footer?: string; imageUrl?: string }
  | {
    kind: "list";
    body: string;
    buttonText: string;
    sections: Array<{ title: string; rows: WhatsAppListRow[] }>;
    footer?: string;
  };
export type WhatsAppBotResponse =
  | WhatsAppBotReply
  | { kind: "sequence"; replies: WhatsAppBotReply[] };

export type WhatsAppCommand =
  | { kind: "help" }
  | { kind: "add_listing" }
  | { kind: "manage_listings" }
  | { kind: "view_requests_matches" }
  | { kind: "view_network_matches" }
  | { kind: "collaboration_request"; requestId: number }
  | { kind: "cancel_collaboration_request"; requestId: number }
  | { kind: "edit_listing"; page: number }
  | { kind: "edit_select"; listingId: number }
  | { kind: "edit_apply"; submissionId: number }
  | { kind: "edit_cancel"; submissionId: number }
  | { kind: "update_listing"; assignments: Array<{ field: string; value: string }> }
  | { kind: "view_listings"; page: number }
  | { kind: "remove_listing"; page: number }
  | { kind: "view_listing"; listingId: number }
  | { kind: "choose_listing_for_removal"; listingId: number }
  | { kind: "confirm_remove_listing"; listingId: number }
  | { kind: "review_item"; itemNumber: number; submissionId?: number }
  | { kind: "review_page"; page: number; submissionId?: number }
  | { kind: "review_more"; itemNumber: number; submissionId?: number }
  | { kind: "edit_item"; itemNumber: number; submissionId?: number }
  | { kind: "cancel_pending"; submissionId?: number }
  | { kind: "cancel" }
  | { kind: "list"; page: number }
  | { kind: "expand_search" }
  | { kind: "search_again" }
  | { kind: "request_collaboration"; propertyId: number }
  | { kind: "confirm"; itemNumber: number; shareWithNetwork: boolean; submissionId?: number }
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
        if (isRecord(candidate.interactive)) {
          const interactive: NonNullable<WhatsAppIncomingMessage["interactive"]> = {};
          if (typeof candidate.interactive.type === "string") interactive.type = candidate.interactive.type;
          if (isRecord(candidate.interactive.button_reply) && typeof candidate.interactive.button_reply.id === "string") {
            interactive.button_reply = {
              id: candidate.interactive.button_reply.id,
              ...(typeof candidate.interactive.button_reply.title === "string"
                ? { title: candidate.interactive.button_reply.title }
                : {}),
            };
          }
          if (isRecord(candidate.interactive.list_reply) && typeof candidate.interactive.list_reply.id === "string") {
            interactive.list_reply = {
              id: candidate.interactive.list_reply.id,
              ...(typeof candidate.interactive.list_reply.title === "string"
                ? { title: candidate.interactive.list_reply.title }
                : {}),
              ...(typeof candidate.interactive.list_reply.description === "string"
                ? { description: candidate.interactive.list_reply.description }
                : {}),
            };
          }
          if (interactive.button_reply || interactive.list_reply) message.interactive = interactive;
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
  const scopedAction = /^qp:(review|review_page|review_more|edit|cancel_pending|confirm_private|confirm_share):(\d+)(?::(\d+))?$/i.exec(value);
  if (scopedAction) {
    const actionName = scopedAction[1]!.toLowerCase();
    const submissionId = Number(scopedAction[2]);
    const itemNumber = Number(scopedAction[3] ?? 0);
    if (Number.isSafeInteger(submissionId) && submissionId > 0) {
      if (actionName === "cancel_pending" && !scopedAction[3]) {
        return { kind: "cancel_pending", submissionId };
      }
      if (scopedAction[3] && Number.isSafeInteger(itemNumber) && itemNumber > 0) {
        switch (actionName) {
          case "review":
            return { kind: "review_item", submissionId, itemNumber };
          case "review_page":
            return { kind: "review_page", submissionId, page: Math.max(1, Math.min(5, itemNumber)) };
          case "review_more":
            return { kind: "review_more", submissionId, itemNumber };
          case "edit":
            return { kind: "edit_item", submissionId, itemNumber };
          case "confirm_private":
            return { kind: "confirm", submissionId, itemNumber, shareWithNetwork: false };
          case "confirm_share":
            return { kind: "confirm", submissionId, itemNumber, shareWithNetwork: true };
        }
      }
    }
  }
  const action = /^qp:(menu|add|manage|network|network_matches|collab_request|collab_cancel|edit_list|edit_page|edit_select|edit_apply|edit_cancel|view|remove|view_page|remove_page|view_select|remove_select|remove_confirm|review|review_page|review_more|edit|cancel_pending|confirm_private|confirm_share|expand_search|search_again|request_collab)(?::(\d+))?$/i.exec(value);
  if (action) {
    const number = Number(action[2] ?? 1);
    switch (action[1]!.toLowerCase()) {
      case "menu":
        return { kind: "help" };
      case "add":
        return { kind: "add_listing" };
      case "manage":
        return { kind: "manage_listings" };
      case "network":
        return { kind: "view_requests_matches" };
      case "network_matches":
        return { kind: "view_network_matches" };
      case "collab_request":
        return Number.isSafeInteger(number) && number > 0 ? { kind: "collaboration_request", requestId: number } : null;
      case "collab_cancel":
        return Number.isSafeInteger(number) && number > 0 ? { kind: "cancel_collaboration_request", requestId: number } : null;
      case "edit_list":
        return { kind: "edit_listing", page: Math.max(1, Math.min(100, number)) };
      case "edit_page":
        return { kind: "edit_listing", page: Math.max(1, Math.min(100, number)) };
      case "edit_select":
        return Number.isSafeInteger(number) && number > 0 ? { kind: "edit_select", listingId: number } : null;
      case "edit_apply":
        return Number.isSafeInteger(number) && number > 0 ? { kind: "edit_apply", submissionId: number } : null;
      case "edit_cancel":
        return Number.isSafeInteger(number) && number > 0 ? { kind: "edit_cancel", submissionId: number } : null;
      case "view":
        return { kind: "view_listings", page: 1 };
      case "remove":
        return { kind: "remove_listing", page: 1 };
      case "view_page":
        return { kind: "view_listings", page: Math.max(1, Math.min(100, number)) };
      case "remove_page":
        return { kind: "remove_listing", page: Math.max(1, Math.min(100, number)) };
      case "view_select":
        return Number.isSafeInteger(number) && number > 0 ? { kind: "view_listing", listingId: number } : null;
      case "remove_select":
        return Number.isSafeInteger(number) && number > 0 ? { kind: "choose_listing_for_removal", listingId: number } : null;
      case "remove_confirm":
        return Number.isSafeInteger(number) && number > 0 ? { kind: "confirm_remove_listing", listingId: number } : null;
      case "expand_search":
        return { kind: "expand_search" };
      case "search_again":
        return { kind: "search_again" };
      case "request_collab":
        return Number.isSafeInteger(number) && number > 0
          ? { kind: "request_collaboration", propertyId: number }
          : null;
      case "review":
        return Number.isSafeInteger(number) && number > 0 ? { kind: "review_item", itemNumber: number } : null;
      case "review_page":
        return { kind: "review_page", page: Math.max(1, Math.min(5, number)) };
      case "review_more":
        return Number.isSafeInteger(number) && number > 0 ? { kind: "review_more", itemNumber: number } : null;
      case "edit":
        return Number.isSafeInteger(number) && number > 0 ? { kind: "edit_item", itemNumber: number } : null;
      case "cancel_pending":
        return { kind: "cancel_pending" };
      case "confirm_private":
        return Number.isSafeInteger(number) && number > 0
          ? { kind: "confirm", itemNumber: number, shareWithNetwork: false }
          : null;
      case "confirm_share":
        return Number.isSafeInteger(number) && number > 0
          ? { kind: "confirm", itemNumber: number, shareWithNetwork: true }
          : null;
    }
  }
  if (/^(1|add listing|add a listing)$/i.test(value)) return { kind: "add_listing" };
  if (/^(2|remove listing|remove a listing)$/i.test(value)) return { kind: "remove_listing", page: 1 };
  if (/^(3|view listings|view my listings)$/i.test(value)) return { kind: "view_listings", page: 1 };
  if (/^(help|start|menu)$/i.test(value) || /^(hi|hello|hey|greetings|good morning|good afternoon|good evening)(?:[\s,!?.].*)?$/i.test(value)) {
    return { kind: "help" };
  }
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
  const listingUpdate = /^update\s+(.+)$/i.exec(value);
  if (listingUpdate) {
    const assignments = parseAssignments(listingUpdate[1]!);
    if (!assignments.length) return null;
    return { kind: "update_listing", assignments };
  }
  return null;
}

export function getWhatsAppMessageText(message: WhatsAppIncomingMessage): string {
  if (message.interactive?.button_reply?.id) return message.interactive.button_reply.id;
  if (message.interactive?.list_reply?.id) return message.interactive.list_reply.id;
  if (message.text?.body) return message.text.body.trim();
  const media = message.image ?? message.document ?? message.audio;
  return media?.caption?.trim() ?? "";
}

