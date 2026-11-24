import assert from "node:assert/strict";
import test from "node:test";
import { parseWhatsAppListingEdits } from "./whatsapp-agent-listing-edit";

test("parses editable listing fields and normalizes numeric values", () => {
  assert.deepEqual(parseWhatsAppListingEdits([
    { field: "price", value: "USD 275,000" },
    { field: "land_size", value: "1,000" },
    { field: "bedrooms", value: "3" },
    { field: "suburb", value: "Avondale" },
  ]), {
    ok: true,
    changes: { price: 275_000, landSize: 1_000, bedrooms: 3, suburb: "Avondale" },
  });
});

test("rejects unsupported fields, invalid numbers, and fractional room counts", () => {
  assert.equal(parseWhatsAppListingEdits([{ field: "status", value: "public" }]).ok, false);
  assert.equal(parseWhatsAppListingEdits([{ field: "price", value: "0" }]).ok, false);
  assert.equal(parseWhatsAppListingEdits([{ field: "bedrooms", value: "2.5" }]).ok, false);
  assert.equal(parseWhatsAppListingEdits(Array.from({ length: 5 }, (_, index) => ({
    field: `value${index}`,
    value: "1",
  }))).ok, false);
});
