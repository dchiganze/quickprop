import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import {
  extractWhatsAppMessages,
  getWhatsAppMessageText,
  parseWhatsAppCommand,
  verifyMetaWebhookSignature,
} from "./agent-network-whatsapp";

test("Meta signature validation rejects missing, malformed, and incorrect signatures", () => {
  const body = Buffer.from('{"object":"whatsapp_business_account"}');
  const secret = "test-meta-app-secret";
  const digest = createHmac("sha256", secret).update(body).digest("hex");

  assert.equal(verifyMetaWebhookSignature(body, `sha256=${digest}`, secret), true);
  assert.equal(verifyMetaWebhookSignature(body, undefined, secret), false);
  assert.equal(verifyMetaWebhookSignature(body, "sha256=bad", secret), false);
  assert.equal(verifyMetaWebhookSignature(body, `sha256=${"0".repeat(64)}`, secret), false);
});

test("webhook parser extracts only supported message metadata from a Meta batch", () => {
  const messages = extractWhatsAppMessages({
    object: "whatsapp_business_account",
    entry: [{
      changes: [{
        value: {
          messages: [
            { id: "wamid.text", from: "263771234567", type: "text", text: { body: "Listing: house" } },
            {
              id: "wamid.file",
              from: "263771234567",
              type: "document",
              document: {
                id: "media-1",
                url: "https://lookaside.fbsbx.com/download/1",
                mime_type: "application/pdf",
                filename: "listing.pdf",
                caption: "Please add this",
                untrusted_extra: "not copied",
              },
            },
            { from: "263771234567", type: "text", text: { body: "missing id" } },
          ],
        },
      }],
    }],
  });

  assert.equal(messages.length, 2);
  assert.equal(messages[1].document?.filename, "listing.pdf");
  assert.equal("untrusted_extra" in (messages[1].document ?? {}), false);
  assert.equal(getWhatsAppMessageText(messages[1]), "Please add this");
  const buttonMessage = extractWhatsAppMessages({
    object: "whatsapp_business_account",
    entry: [{
      changes: [{
        value: {
          messages: [{
            id: "wamid.button",
            from: "263771234567",
            type: "interactive",
            interactive: { type: "button_reply", button_reply: { id: "qp:add", title: "Add listing" } },
          }],
        },
      }],
    }],
  });
  assert.equal(buttonMessage[0]?.interactive?.button_reply?.id, "qp:add");
  assert.equal(getWhatsAppMessageText(buttonMessage[0]!), "qp:add");
  assert.deepEqual(extractWhatsAppMessages({ object: "wrong", entry: [] }), []);
});

test("WhatsApp commands are explicit and update fields use semicolon separators", () => {
  assert.deepEqual(parseWhatsAppCommand("qp:confirm_share:2"), {
    kind: "confirm",
    itemNumber: 2,
    shareWithNetwork: true,
  });
  assert.deepEqual(parseWhatsAppCommand("qp:confirm_share:18:2"), {
    kind: "confirm",
    submissionId: 18,
    itemNumber: 2,
    shareWithNetwork: true,
  });
  assert.deepEqual(parseWhatsAppCommand("qp:review_page:18:2"), {
    kind: "review_page",
    submissionId: 18,
    page: 2,
  });
  assert.deepEqual(parseWhatsAppCommand("qp:view_select:44"), { kind: "view_listing", listingId: 44 });
  assert.deepEqual(parseWhatsAppCommand("qp:manage"), { kind: "manage_listings" });
  assert.deepEqual(parseWhatsAppCommand("qp:network"), { kind: "view_requests_matches" });
  assert.deepEqual(parseWhatsAppCommand("qp:network_matches"), { kind: "view_network_matches" });
  assert.deepEqual(parseWhatsAppCommand("qp:collab_request:8"), { kind: "collaboration_request", requestId: 8 });
  assert.deepEqual(parseWhatsAppCommand("qp:collab_cancel:8"), { kind: "cancel_collaboration_request", requestId: 8 });
  assert.deepEqual(parseWhatsAppCommand("qp:edit_select:44"), { kind: "edit_select", listingId: 44 });
  assert.deepEqual(parseWhatsAppCommand("UPDATE land size=1000; price=275000"), {
    kind: "update_listing",
    assignments: [
      { field: "land_size", value: "1000" },
      { field: "price", value: "275000" },
    ],
  });
  assert.deepEqual(parseWhatsAppCommand("2"), { kind: "remove_listing", page: 1 });
  assert.deepEqual(parseWhatsAppCommand("CONFIRM 2 SHARE"), {
    kind: "confirm",
    itemNumber: 2,
    shareWithNetwork: true,
  });
  assert.deepEqual(parseWhatsAppCommand("update 1 price=USD 275,000; suburb=Avondale"), {
    kind: "update",
    itemNumber: 1,
    assignments: [
      { field: "price", value: "USD 275,000" },
      { field: "suburb", value: "Avondale" },
    ],
  });
  assert.deepEqual(parseWhatsAppCommand("list 2"), { kind: "list", page: 2 });
  assert.deepEqual(parseWhatsAppCommand("qp:expand_search"), { kind: "expand_search" });
  assert.deepEqual(parseWhatsAppCommand("qp:request_collab:42"), {
    kind: "request_collaboration",
    propertyId: 42,
  });
  assert.deepEqual(parseWhatsAppCommand("qp:search_again"), { kind: "search_again" });
  for (const greeting of ["hi", "hello", "hey", "good morning", "Hi Douglas!", "HELP", "start", "menu"]) {
    assert.deepEqual(parseWhatsAppCommand(greeting), { kind: "help" });
  }
});

