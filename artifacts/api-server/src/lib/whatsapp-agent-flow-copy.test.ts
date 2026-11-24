import assert from "node:assert/strict";
import test from "node:test";
import type { AgentNetworkExtraction } from "@workspace/db";
import {
  directBuyerSearchReply,
  isDirectBuyerSearch,
  previewReply,
  reviewItemReply,
} from "./whatsapp-agent-flow";

const pendingListing: AgentNetworkExtraction["items"][number] = {
  intent: "property",
  confidence: 1,
  property: {
    price: 350_000,
    suburb: "Avondale",
    bedrooms: 3,
  },
  reviewStatus: "needs_review",
};

const pendingBuyerRequirement: AgentNetworkExtraction["items"][number] = {
  intent: "buyer_requirement",
  confidence: 1,
  buyerRequirement: {
    propertyType: "home",
    listingType: null,
    budgetMax: 275_000,
    areas: ["Avondale"],
    bedroomsMin: 3,
  },
  reviewStatus: "needs_review",
};

test("a single buyer search returns matches directly but explicit requirements still review", () => {
  const extraction = { items: [pendingBuyerRequirement] };
  assert.equal(isDirectBuyerSearch({
    id: "wamid-search",
    from: "263771234567",
    type: "text",
    text: { body: "Find me a 3 bedroom home in Avondale. Max price USD 275,000" },
  }, extraction), true);
  assert.equal(isDirectBuyerSearch({
    id: "wamid-requirement",
    from: "263771234567",
    type: "text",
    text: { body: "Buyer requirement: John needs a 3 bedroom home in Avondale" },
  }, extraction), false);
  assert.equal(isDirectBuyerSearch({
    id: "wamid-voice-search",
    from: "263771234567",
    type: "audio",
    audio: { voice: true },
  }, extraction), true);
  assert.equal(isDirectBuyerSearch({
    id: "wamid-named-buyer",
    from: "263771234567",
    type: "text",
    text: { body: "Find a home for John in Avondale" },
  }, {
    items: [{
      ...pendingBuyerRequirement,
      buyerRequirement: { ...pendingBuyerRequirement.buyerRequirement!, buyerName: "John" },
    }],
  }), false);
  assert.equal(isDirectBuyerSearch({
    id: "wamid-batch",
    from: "263771234567",
    type: "text",
    text: { body: "Avondale buyer requirements" },
  }, { items: [pendingBuyerRequirement, pendingBuyerRequirement] }), false);
});

test("direct search shows collaboration results and an optional expand action", () => {
  const reply = directBuyerSearchReply({
    needsDetails: false,
    matches: [{
      listing: {
        reference: "QP-0041",
        title: "Avondale family home",
        price: 250_000,
        currency: "USD",
        suburb: "Avondale",
        city: "Harare",
        bedrooms: 3,
        propertyType: "house",
        listingType: "sale",
      },
      matchPercent: 92,
    }],
  });
  assert.equal(reply.kind, "buttons");
  if (reply.kind !== "buttons") return;
  assert.match(reply.body, /Here are 1 Agent Network listing/);
  assert.match(reply.body, /QP-0041/);
  assert.match(reply.body, /No buyer request was saved to your profile/);
  assert.deepEqual(reply.buttons.map((button) => button.title), ["Expand search", "New search", "Main menu"]);
});

test("voice-note review says what was understood and what to do next", () => {
  const reply = previewReply(
    { items: [pendingListing] },
    1,
    "Voice note received.",
    42,
  );

  assert.equal(reply.kind, "list");
  if (reply.kind !== "list") return;
  assert.match(reply.body, /Voice note received/);
  assert.match(reply.body, /I found 1 listing to review/);
  assert.match(reply.body, /Nothing has been saved or shared yet/);
  assert.match(reply.body, /Tap “Choose item” below/);
  assert.equal(reply.buttonText, "Choose item");
  assert.match(reply.sections[0]!.rows[0]!.description ?? "", /Avondale/);
});

test("listing review explains missing details and publish visibility", () => {
  const reply = reviewItemReply(pendingListing, 1, 42);
  assert.equal(reply.kind, "buttons");
  if (reply.kind !== "buttons") return;
  assert.match(reply.body, /I understood this as/);
  assert.match(reply.body, /title missing/);
  assert.match(reply.body, /Nothing has been saved or shared yet/);
  assert.match(reply.body, /Agent Network matching only, not publicly/);
  assert.deepEqual(reply.buttons.map((button) => button.title), [
    "Publish listing",
    "Edit this listing",
    "More options",
  ]);
});

test("review summary distinguishes completed items from items still pending", () => {
  const reply = previewReply({
    items: [
      { ...pendingListing, reviewStatus: "confirmed" },
      pendingListing,
    ],
  });

  assert.match(reply.body, /1 item already confirmed; 1 still waiting for review/);
});
