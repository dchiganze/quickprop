const TEXT_FIELDS = new Set(["title", "description", "propertyType", "listingType", "currency", "suburb", "city"]);
const NUMBER_FIELDS = new Set(["price", "bedrooms", "bathrooms", "parking", "landSize", "buildingSize"]);

const FIELD_ALIASES: Record<string, string> = {
  bedrooms: "bedrooms",
  bathrooms: "bathrooms",
  buildingsize: "buildingSize",
  building_size: "buildingSize",
  buildingSize: "buildingSize",
  city: "city",
  currency: "currency",
  description: "description",
  land_size: "landSize",
  landsize: "landSize",
  landSize: "landSize",
  listing_type: "listingType",
  listingtype: "listingType",
  listingType: "listingType",
  parking: "parking",
  price: "price",
  property_type: "propertyType",
  propertytype: "propertyType",
  propertyType: "propertyType",
  suburb: "suburb",
  title: "title",
};

export type WhatsAppListingEdit =
  & Partial<Record<"title" | "description" | "propertyType" | "listingType" | "currency" | "suburb" | "city", string>>
  & Partial<Record<"price" | "bedrooms" | "bathrooms" | "parking" | "landSize" | "buildingSize", number>>;

export type WhatsAppListingEditParseResult =
  | { ok: true; changes: WhatsAppListingEdit }
  | { ok: false; error: string };

export function parseWhatsAppListingEdits(
  assignments: Array<{ field: string; value: string }>,
): WhatsAppListingEditParseResult {
  if (!assignments.length) {
    return { ok: false, error: "Send at least one field=value pair to update." };
  }
  if (assignments.length > 4) {
    return { ok: false, error: "Change up to four fields at a time so you can review each change clearly." };
  }

  const changes: Record<string, string | number> = {};
  for (const assignment of assignments) {
    const key = assignment.field.replace(/[\s-]+/g, "_");
    const field = FIELD_ALIASES[key] ?? FIELD_ALIASES[assignment.field];
    if (!field) {
      return {
        ok: false,
        error: `I can’t edit “${assignment.field}” here. Supported fields: title, description, propertyType, listingType, price, currency, suburb, city, bedrooms, bathrooms, parking, landSize, buildingSize.`,
      };
    }

    const rawValue = assignment.value.trim();
    if (!rawValue) return { ok: false, error: `Add a value for ${assignment.field}.` };
    if (TEXT_FIELDS.has(field)) {
      changes[field] = rawValue.slice(0, field === "description" ? 160 : 80);
      continue;
    }
    if (!NUMBER_FIELDS.has(field)) continue;

    const numericValue = Number(rawValue.replace(/,/g, "").replace(/^(USD|US\$)\s*/i, ""));
    if (!Number.isFinite(numericValue) || numericValue < 0 || (field === "price" && numericValue === 0)) {
      return {
        ok: false,
        error: field === "price"
          ? "Price must be a number greater than zero."
          : `${assignment.field} must be a number zero or greater.`,
      };
    }
    if (["bedrooms", "bathrooms", "parking"].includes(field) && !Number.isInteger(numericValue)) {
      return { ok: false, error: `${assignment.field} must be a whole number.` };
    }
    changes[field] = numericValue;
  }

  return Object.keys(changes).length
    ? { ok: true, changes: changes as WhatsAppListingEdit }
    : { ok: false, error: "No editable listing fields were found." };
}

export function formatWhatsAppListingEditValue(value: string | number | null | undefined): string {
  if (value == null || value === "") return "not set";
  return String(value);
}
