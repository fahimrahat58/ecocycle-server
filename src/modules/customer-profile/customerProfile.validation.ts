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

export type ListCustomerPaymentsQuery = z.infer<
  typeof listCustomerPaymentsQuerySchema
>;
export type ListRecyclingResultsQuery = z.infer<
  typeof listRecyclingResultsQuerySchema
>;
