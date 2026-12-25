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

const sortOrder = z.preprocess(
  (value) => (typeof value === "string" ? value.trim().toLowerCase() : value),
  z.enum(["newest", "oldest"]).default("newest"),
);

export const listCustomerPaymentsQuerySchema = z
  .object({
    page: positiveInteger(100000).default(1),
    limit: positiveInteger(100).default(10),
    status: z.preprocess(
      (value) => (typeof value === "string" ? value.trim().toUpperCase() : value),
      z.enum([...PAYMENT_STATUSES]).optional(),
    ),
    sort: sortOrder,
  })
  .strict();

export const listRecyclingResultsQuerySchema = z
  .object({
    page: positiveInteger(100000).default(1),
    limit: positiveInteger(100).default(10),
    sort: sortOrder,
  })
  .strict();

const emptyToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

// Shared profile field schemas. Only safe, self-editable fields are accepted;
// `.strict()` on each schema rejects role, email, id, isActive and any other
// protected field with a 400 instead of silently ignoring it.
const profileNameSchema = z.preprocess(
  emptyToUndefined,
  z.string().trim().min(2).max(100).optional(),
);

const profilePhoneNumberSchema = z.preprocess(
  emptyToUndefined,
  z.string().trim().min(7).max(30).regex(/^[+0-9()\-\s]+$/, "Phone number contains invalid characters").optional(),
);

// Must be a URL returned by our upload flow (Cloudinary https) or omitted/null to clear.
const profileImageSchema = z.preprocess(
  (v) => (v === "" ? null : v),
  z.string().trim().url().max(500).refine((u) => u.startsWith("https://"), "Image URL must use https").nullable().optional(),
);

export const updateCustomerProfileSchema = z
  .object({
    name: profileNameSchema,
    phoneNumber: profilePhoneNumberSchema,
    image: profileImageSchema,
  })
  .strict()
  .refine((v) => v.name !== undefined || v.phoneNumber !== undefined || v.image !== undefined, {
    message: "Provide at least one field to update",
  });

export const updateAdminProfileSchema = z
  .object({
    name: profileNameSchema,
    image: profileImageSchema,
  })
  .strict()
  .refine((v) => v.name !== undefined || v.image !== undefined, {
    message: "Provide at least one field to update",
  });

export const updateOperatorProfileSchema = z
  .object({
    name: profileNameSchema,
    phoneNumber: profilePhoneNumberSchema,
    image: profileImageSchema,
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
export type UpdateAdminProfileInput = z.infer<typeof updateAdminProfileSchema>;
export type UpdateOperatorProfileInput = z.infer<typeof updateOperatorProfileSchema>;
