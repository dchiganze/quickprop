import assert from "node:assert/strict";
import test from "node:test";
import { buildWhatsAppMessagePayload } from "./whatsapp-agent-media";

test("builds WhatsApp quick-reply button payloads", () => {
  const payload = buildWhatsAppMessagePayload("263771234567", {
    kind: "buttons",
    body: "Welcome. Choose an action.",
    buttons: [
      { id: "qp:add", title: "Add listing" },
      { id: "qp:remove", title: "Remove listing" },
      { id: "qp:view", title: "View listings" },
    ],
  });

  assert.deepEqual(payload, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: "263771234567",
    type: "interactive",
    interactive: {
      type: "button",
      body: { text: "Welcome. Choose an action." },
      action: {
        buttons: [
          { type: "reply", reply: { id: "qp:add", title: "Add listing" } },
          { type: "reply", reply: { id: "qp:remove", title: "Remove listing" } },
          { type: "reply", reply: { id: "qp:view", title: "View listings" } },
        ],
      },
    },
  });
});

test("builds WhatsApp list payloads with selectable rows", () => {
  const payload = buildWhatsAppMessagePayload("263771234567", {
    kind: "list",
    body: "Choose one of your listings.",
    buttonText: "View listing",
    sections: [{
      title: "Your listings",
      rows: [{ id: "qp:view_select:44", title: "QP-0044 3-bed home", description: "Avondale · USD 350,000" }],
    }],
  });

  assert.deepEqual(payload, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: "263771234567",
    type: "interactive",
    interactive: {
      type: "list",
      body: { text: "Choose one of your listings." },
      action: {
        button: "View listing",
        sections: [{
          title: "Your listings",
          rows: [{
            id: "qp:view_select:44",
            title: "QP-0044 3-bed home",
            description: "Avondale · USD 350,000",
          }],
        }],
      },
    },
  });
});

test("attaches a listing image to an interactive result and supports text-only image captions", () => {
  const buttons = buildWhatsAppMessagePayload("263771234567", {
    kind: "buttons",
    body: "1/1 · QP-0041 — Avondale home",
    imageUrl: "https://images.example.test/qp-0041.jpg",
    buttons: [{ id: "qp:request_collab:41", title: "Request collab" }],
  });
  const interactive = buttons.interactive as { header: unknown };
  assert.deepEqual(interactive.header, {
    type: "image",
    image: { link: "https://images.example.test/qp-0041.jpg" },
  });

  const image = buildWhatsAppMessagePayload("263771234567", {
    kind: "image",
    body: "1/1 · QP-0041 — Your listing",
    imageUrl: "https://images.example.test/qp-0041.jpg",
  });
  assert.deepEqual(image, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: "263771234567",
    type: "image",
    image: {
      link: "https://images.example.test/qp-0041.jpg",
      caption: "1/1 · QP-0041 — Your listing",
    },
  });
});

test("rejects interactive messages outside WhatsApp row and button limits", () => {
  assert.throws(() => buildWhatsAppMessagePayload("263771234567", {
    kind: "buttons",
    body: "Too many choices",
    buttons: [
      { id: "1", title: "One" },
      { id: "2", title: "Two" },
      { id: "3", title: "Three" },
      { id: "4", title: "Four" },
    ],
  }));
  assert.throws(() => buildWhatsAppMessagePayload("263771234567", {
    kind: "list",
    body: "Too many listings",
    buttonText: "Select",
    sections: [{ title: "Listings", rows: Array.from({ length: 11 }, (_, i) => ({ id: String(i), title: `Listing ${i}` })) }],
  }));
});
