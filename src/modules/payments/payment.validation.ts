import { z } from "zod";
import { collectionRequestIdParamSchema } from "../collection-requests/collectionRequest.validation.js";
import { PAYMENT_STATUSES } from "../../models/index.js";

const MAX_FINAL_AMOUNT = 1_000_000;
const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

const positiveInteger = (max: number) =>
  z.preprocess(
    (value) => {
      if (typeof value !== "string" || !/^\d+$/.test(value)) {
        return value;
      }
      return Number(value);
    },
    z.number().int().min(1).max(max),
  );

export const setFinalAmountSchema = z.preprocess(
  (value) => (value === undefined ? {} : value),
  z
    .object({
      // Legacy compatibility: older admin clients sent finalAmount. The server now
      // computes the authoritative fee from actual collected weights + category
      // price snapshots, so this value is ignored when present.
      finalAmount: z
        .number()
        .finite("Final amount must be a finite number")
        .positive("Final amount must be greater than 0")
        .max(
          MAX_FINAL_AMOUNT,
          `Final amount cannot exceed ${MAX_FINAL_AMOUNT}`,
        )
        .refine(
          (value) => {
            const cents = Math.round(value * 100);
            return (
              Number.isSafeInteger(cents) &&
              Math.abs(value - cents / 100) < Number.EPSILON * 100
            );
          },
          "Final amount cannot have more than 2 decimal places",
        )
        .optional(),
    })
    .strict(),
);

// Payment requests must not accept a client-supplied amount, currency or
// payment status. An empty body is the only valid payload.
export const startPaymentSchema = z.preprocess(
  (value) => (value === undefined ? {} : value),
  z.object({}).strict(),
);

// Confirm requests must carry only the Stripe Checkout Session ID (from the
// redirect). It is used as a lookup key; payment is still verified server-side
// against Stripe and only marked PAID when Stripe confirms it.
export const confirmPaymentSchema = z
  .object({
    sessionId: z
      .string()
      .trim()
      .min(1, "sessionId is required")
      .max(255, "sessionId is too long")
      .regex(/^cs_[A-Za-z0-9_]+$/, "sessionId must be a Stripe Checkout Session id"),
  })
  .strict();

export const collectionRequestPaymentIdParamSchema =
  collectionRequestIdParamSchema;

export const listAdminPaymentsQuerySchema = z
  .object({
    page: positiveInteger(100000).default(1),
    limit: positiveInteger(100).default(10),
    search: z.string().trim().min(1).max(100).optional(),
    paymentStatus: z.preprocess(
      (value) => (typeof value === "string" ? value.trim().toUpperCase() : value),
      z.enum([...PAYMENT_STATUSES]).optional(),
    ),
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/, "Currency must be a 3-letter ISO code")
      .optional(),
    createdFrom: z.coerce.date().optional(),
    createdTo: z.coerce.date().optional(),
    sort: z.preprocess(
      (value) => (typeof value === "string" ? value.trim() : value),
      z.enum(["newest", "oldest", "amount_desc", "amount_asc"]).default("newest"),
    ),
  })
  .strict()
  .refine(
    (value) => !(value.createdFrom && value.createdTo) || value.createdFrom <= value.createdTo,
    { message: "createdFrom must be before or equal to createdTo", path: ["createdFrom"] },
  );

export const paymentIdParamSchema = z
  .object({
    id: z.string().regex(OBJECT_ID_PATTERN, "Payment id must be a valid MongoDB ObjectId"),
  })
  .strict();

export type SetFinalAmountInput = z.infer<typeof setFinalAmountSchema>;
export type ConfirmPaymentInput = z.infer<typeof confirmPaymentSchema>;
export type ListAdminPaymentsQuery = z.infer<typeof listAdminPaymentsQuerySchema>;
