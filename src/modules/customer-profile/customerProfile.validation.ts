import { z } from "zod";
import { PAYMENT_STATUSES } from "../../models/index.js";

const positiveInteger = (max: number) =>
  z.preprocess(
    (value) => {
      if (typeof value !== "string" || !/^\d+$/.test(value)) return value;
      return Number(value);
    },
    z.number().int().min(1).max(max),
  );

export const listCustomerPaymentsQuerySchema = z
  .object({
    page: positiveInteger(100000).default(1),
    limit: positiveInteger(100).default(10),
    status: z.preprocess(
      (value) => (typeof value === "string" ? value.trim().toUpperCase() : value),
      z.enum([...PAYMENT_STATUSES]).optional(),
    ),
  })
  .strict();

export const listRecyclingResultsQuerySchema = z
  .object({
    page: positiveInteger(100000).default(1),
    limit: positiveInteger(100).default(10),
  })
  .strict();

const emptyToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

export const updateCustomerProfileSchema = z
  .object({
    name: z.preprocess(emptyToUndefined, z.string().trim().min(2).max(100).optional()),
    phoneNumber: z.preprocess(
      emptyToUndefined,
      z.string().trim().min(7).max(30).regex(/^[+0-9()\-\s]+$/, "Phone number contains invalid characters").optional(),
    ),
    // Must be a URL returned by our upload flow (Cloudinary https) or omitted/null to clear.
    image: z.preprocess(
      (v) => (v === "" ? null : v),
      z.string().trim().url().max(500).refine((u) => u.startsWith("https://"), "Image URL must use https").nullable().optional(),
    ),
  })
  .strict()
  .refine((v) => v.name !== undefined || v.phoneNumber !== undefined || v.image !== undefined, {
    message: "Provide at least one field to update",
  });

export type ListCustomerPaymentsQuery = z.infer<
  typeof listCustomerPaymentsQuerySchema
>;
export type ListRecyclingResultsQuery = z.infer<
  typeof listRecyclingResultsQuerySchema
>;
export type UpdateCustomerProfileInput = z.infer<typeof updateCustomerProfileSchema>;
