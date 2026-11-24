import assert from "node:assert/strict";
import test from "node:test";
import { ai } from "@workspace/integrations-gemini-ai";
import { extractAgentNetworkSubmission } from "./agent-network-extraction";

type MockableGeminiModels = {
  generateContent: (request: unknown) => Promise<{ text?: string }>;
};

const models = ai.models as unknown as MockableGeminiModels;

const validPropertyResponse = JSON.stringify({
  items: [{
    intent: "property",
    confidence: 95,
    property: {
      title: "3 bedroom house",
      propertyType: "house",
      listingType: "sale",
      price: 350_000,
      currency: "USD",
      suburb: "Highlands",
      city: "Harare",
      bedrooms: 3,
      landSize: "1000 square meters",
    },
  }],
});

test("retries one schema-invalid extraction with corrective guidance", async () => {
  const originalGenerateContent = models.generateContent;
  const requests: unknown[] = [];
  let call = 0;
  models.generateContent = async (request) => {
    requests.push(request);
    call += 1;
    return { text: call === 1 ? JSON.stringify({ items: [] }) : validPropertyResponse };
  };

  try {
    const result = await extractAgentNetworkSubmission({
      message: "Upload a 3 bedroom house in Highlands for USD 350,000 for sale.",
      files: [],
    });

    assert.equal(requests.length, 2);
    assert.equal(result.items[0]?.property?.price, 350_000);
    assert.equal(result.items[0]?.property?.landSize, 1_000);
    const secondRequest = requests[1] as {
      contents: Array<{ parts: Array<{ text?: string }> }>;
    };
    assert.match(secondRequest.contents[0]!.parts[0]!.text ?? "", /Retry guidance:/);
    assert.match(secondRequest.contents[0]!.parts[0]!.text ?? "", /validation issues/);
  } finally {
    models.generateContent = originalGenerateContent;
  }
});

test("reports the final schema failure after exactly one retry", async () => {
  const originalGenerateContent = models.generateContent;
  let calls = 0;
  models.generateContent = async () => {
    calls += 1;
    return { text: JSON.stringify({ items: [] }) };
  };

  try {
    const error = await extractAgentNetworkSubmission({
      message: "A listing message",
      files: [],
    }).catch((caught: unknown) => caught);

    assert.ok(error instanceof Error);
    const details = error as Error & {
      diagnosticCode?: string;
      attempts?: number;
      schemaIssues?: string[];
    };
    assert.equal(calls, 2);
    assert.equal(details.diagnosticCode, "invalid_model_schema");
    assert.equal(details.attempts, 2);
    assert.deepEqual(details.schemaIssues, ["too_small:items"]);
  } finally {
    models.generateContent = originalGenerateContent;
  }
});
