import { z } from "zod";

const listingTypeSchema = z.preprocess((value) => {
  if (typeof value !== "string") return value;
  const normalized = value.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  if (!normalized) return null;
  if (["sale", "for sale", "selling"].includes(normalized)) return "sale";
  if (["rent", "for rent", "to rent", "rental", "letting"].includes(normalized)) return "rent";
  return normalized;
}, z.enum(["sale", "rent"]).nullable().default(null));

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
  landSize: z.number().nullable().default(null),
  buildingSize: z.number().nullable().default(null),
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
