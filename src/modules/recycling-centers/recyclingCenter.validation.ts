import { z } from "zod";

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
const positiveInteger = (max: number) =>
  z.preprocess((value) => {
    if (typeof value !== "string" || !/^\d+$/.test(value)) return value;
    return Number(value);
  }, z.number().int().min(1).max(max));

const name = z.string().trim().min(2).max(200);
const address = z.string().trim().max(200).optional();
const description = z.string().trim().max(500).optional();

export const createRecyclingCenterSchema = z
  .object({
    name,
    address,
    description,
    isActive: z.boolean().optional(),
  })
  .strict();

export const updateRecyclingCenterSchema = z
  .object({
    name: name.optional(),
    address: z.union([address, z.literal(null)]).optional(),
    description: z.union([description, z.literal(null)]).optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field must be provided for update",
  });

export const listRecyclingCentersQuerySchema = z
  .object({
    page: positiveInteger(100000).default(1),
    limit: positiveInteger(100).default(10),
    search: z.string().trim().min(1).max(100).optional(),
    status: z.enum(["active", "inactive"]).optional(),
  })
  .strict();

export const activeRecyclingCentersQuerySchema = z
  .object({
    page: positiveInteger(100000).default(1),
    limit: positiveInteger(100).default(10),
    search: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

export const recyclingCenterIdParamSchema = z
  .object({
    id: z
      .string()
      .regex(OBJECT_ID_PATTERN, "Recycling center id must be a valid MongoDB ObjectId"),
  })
  .strict();

export const recyclingCenterStatusSchema = z.object({ isActive: z.boolean() }).strict();

export type CreateRecyclingCenterInput = z.infer<typeof createRecyclingCenterSchema>;
export type UpdateRecyclingCenterInput = z.infer<typeof updateRecyclingCenterSchema>;
export type ListRecyclingCentersQuery = z.infer<typeof listRecyclingCentersQuerySchema>;
export type ActiveRecyclingCentersQuery = z.infer<typeof activeRecyclingCentersQuerySchema>;
