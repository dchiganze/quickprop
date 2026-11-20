import assert from "node:assert/strict";
import test from "node:test";
import type { AgentNetworkExtraction } from "@workspace/db";
import { previewReply, reviewItemReply } from "./whatsapp-agent-flow";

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
