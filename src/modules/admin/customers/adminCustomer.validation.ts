import { z } from "zod";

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

const page = positiveInteger(100000).default(1);
const limit = positiveInteger(100).default(10);
const search = z.string().trim().min(1).max(100);

export const listCustomersQuerySchema = z
  .object({
    page,
    limit,
    search: search.optional(),
    // Optional account status filter: active (default when omitted), inactive, or all.
    status: z.enum(["active", "inactive", "all"]).optional(),
    sort: z
      .preprocess(
        (value) => (typeof value === "string" ? value.trim().toLowerCase() : value),
        z
          .enum(["newest", "oldest", "name_asc", "name_desc", "requests_desc", "requests_asc"])
          .default("newest"),
      )
      .optional(),
  })
  .strict();

export const customerIdParamSchema = z
  .object({
    id: z.string().regex(OBJECT_ID_PATTERN, "Customer id must be a valid MongoDB ObjectId"),
  })
  .strict();

export type ListCustomersQuery = z.infer<typeof listCustomersQuerySchema>;
