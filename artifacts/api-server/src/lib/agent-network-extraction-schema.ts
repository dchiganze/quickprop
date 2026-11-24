import { z } from "zod";

const listingTypeSchema = z.preprocess((value) => {
  if (typeof value !== "string") return value;
  const normalized = value.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  if (!normalized) return null;
  if (["sale", "for sale", "selling"].includes(normalized)) return "sale";
  if (["rent", "for rent", "to rent", "rental", "letting"].includes(normalized)) return "rent";
  return normalized;
}, z.enum(["sale", "rent"]).nullable().default(null));

function areaInSquareMetres(value: unknown): unknown {
  if (typeof value !== "string") return value;

  const match = value.trim().match(/^([\d,.\s]+)\s*(.*?)$/);
  if (!match) return value;

  const rawNumber = match[1]!.replace(/\s/g, "");
  const numberParts = rawNumber.split(",");
  const numberText = rawNumber.includes(",") && !rawNumber.includes(".")
    ? numberParts.slice(1).every((part) => part.length === 3)
      ? rawNumber.replace(/,/g, "")
      : numberParts.length === 2
        ? `${numberParts[0]}.${numberParts[1]}`
        : rawNumber
    : rawNumber.replace(/,/g, "");
  const amount = Number(numberText);
  if (!Number.isFinite(amount)) return value;

  const unit = match[2]!.toLowerCase().replace(/\./g, "").replace(/\s+/g, " ").trim();
  if (!unit) return amount;
  if (/^(?:m2|m²|sqm|sq m|square meters?|square metres?)$/.test(unit)) return amount;
  if (/^(?:ha|hectares?)$/.test(unit)) return amount * 10_000;
  if (/^(?:ac|acre|acres)$/.test(unit)) return amount * 4_046.8564224;
  if (/^(?:ft2|ft²|sq ft|sqft|square feet|square foot)$/.test(unit)) return amount * 0.09290304;
  if (/^(?:yd2|yd²|sq yd|sqyd|square yards?)$/.test(unit)) return amount * 0.83612736;

  return value;
}

const areaSizeSchema = z.preprocess(
  areaInSquareMetres,
  z.number().nullable().default(null),
);

const propertyExtractionSchema = z.object({
  title: z.string().nullable().default(null),
  description: z.string().nullable().default(null),
  propertyType: z.string().nullable().default(null),
  listingType: listingTypeSchema,
  price: z.number().nullable().default(null),
  currency: z.string().nullable().default("USD"),
  suburb: z.string().nullable().default(null),
  city: z.string().nullable().default(null),
  bedrooms: z.number().int().nullable().default(null),
  bathrooms: z.number().int().nullable().default(null),
  parking: z.number().int().nullable().default(null),
  landSize: areaSizeSchema,
  buildingSize: areaSizeSchema,
  features: z.array(z.string()).default([]),
  photos: z.array(z.number().int()).default([]),
  agentName: z.string().nullable().default(null),
  sellerName: z.string().nullable().default(null),
  sellerPhone: z.string().nullable().default(null),
  sellerEmail: z.string().nullable().default(null),
});

const requirementExtractionSchema = z.object({
  buyerName: z.string().nullable().default(null),
  phone: z.string().nullable().default(null),
  email: z.string().nullable().default(null),
  propertyType: z.string().nullable().default(null),
  listingType: listingTypeSchema,
  budgetMin: z.number().nullable().default(null),
  budgetMax: z.number().nullable().default(null),
  currency: z.string().nullable().default("USD"),
  areas: z.array(z.string()).default([]),
  bedroomsMin: z.number().int().nullable().default(null),
  bedroomsMax: z.number().int().nullable().default(null),
  requiredFeatures: z.array(z.string()).default([]),
  preferredFeatures: z.array(z.string()).default([]),
  otherPreferences: z.array(z.string()).default([]),
  financing: z.string().nullable().default(null),
  urgency: z.string().nullable().default(null),
});

const extractionItemSchema = z.object({
  intent: z.enum(["property", "buyer_requirement", "unknown"]),
  confidence: z.number().min(0).max(100),
  property: propertyExtractionSchema.nullable().optional().transform((value) => value ?? undefined),
  buyerRequirement: requirementExtractionSchema.nullable().optional().transform((value) => value ?? undefined),
  clarificationQuestion: z.string().nullable().optional(),
});

const extractionSchema = z.object({
  items: z.array(extractionItemSchema).min(1).max(40),
});

export function safeParseAgentNetworkExtraction(value: unknown) {
  return extractionSchema.safeParse(value);
}
