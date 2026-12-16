import { z } from "zod";
import { collectionRequestIdParamSchema } from "../collection-requests/collectionRequest.validation.js";

const MAX_FINAL_AMOUNT = 1_000_000;

export const setFinalAmountSchema = z
  .object({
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
      ),
  })
  .strict();

// Payment requests must not accept a client-supplied amount, currency or
// payment status. An empty body is the only valid payload.
export const startPaymentSchema = z.preprocess(
  (value) => (value === undefined ? {} : value),
  z.object({}).strict(),
);

export const collectionRequestPaymentIdParamSchema =
  collectionRequestIdParamSchema;

export type SetFinalAmountInput = z.infer<typeof setFinalAmountSchema>;
