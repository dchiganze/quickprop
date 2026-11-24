import assert from "node:assert/strict";
import test from "node:test";
import { safeParseAgentNetworkExtraction } from "./agent-network-extraction-schema";

test("normalizes Gemini listing phrases and null irrelevant fields", () => {
  const parsed = safeParseAgentNetworkExtraction({
    items: [{
      intent: "property",
      confidence: 95,
      property: {
        listingType: "for sale",
        price: 350000,
        suburb: "Avondale",
        bedrooms: 3,
      },
      buyerRequirement: null,
    }],
  });

  assert.equal(parsed.success, true);
  if (!parsed.success) return;
  assert.equal(parsed.data.items[0]?.property?.listingType, "sale");
  assert.equal(parsed.data.items[0]?.buyerRequirement, undefined);
});

test("normalizes common rental phrasing", () => {
  const parsed = safeParseAgentNetworkExtraction({
    items: [{
      intent: "buyer_requirement",
      confidence: 90,
      property: null,
      buyerRequirement: {
        listingType: "to rent",
        budgetMax: 1200,
        areas: ["Avondale"],
      },
    }],
  });

  assert.equal(parsed.success, true);
  if (!parsed.success) return;
  assert.equal(parsed.data.items[0]?.property, undefined);
  assert.equal(parsed.data.items[0]?.buyerRequirement?.listingType, "rent");
});

test("normalizes land and building area strings to square metres", () => {
  const parsed = safeParseAgentNetworkExtraction({
    items: [{
      intent: "property",
      confidence: 95,
      property: {
        landSize: "1,000 square meters",
        buildingSize: "150 sqm",
      },
    }],
  });

  assert.equal(parsed.success, true);
  if (!parsed.success) return;
  assert.equal(parsed.data.items[0]?.property?.landSize, 1_000);
  assert.equal(parsed.data.items[0]?.property?.buildingSize, 150);
});

test("converts hectares and acres to square metres", () => {
  const parsed = safeParseAgentNetworkExtraction({
    items: [{
      intent: "property",
      confidence: 95,
      property: {
        landSize: "1 hectare",
        buildingSize: "1 acre",
      },
    }],
  });

  assert.equal(parsed.success, true);
  if (!parsed.success) return;
  assert.equal(parsed.data.items[0]?.property?.landSize, 10_000);
  assert.equal(parsed.data.items[0]?.property?.buildingSize, 4_046.8564224);
});
