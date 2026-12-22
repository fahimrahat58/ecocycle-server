import { z } from "zod";

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
const positiveInteger = (max: number) =>
  z.preprocess((value) => {
    if (typeof value !== "string" || !/^\d+$/.test(value)) return value;
    return Number(value);
  }, z.number().int().min(1).max(max));

const name = z.string().trim().min(2).max(100);
const cityOrDistrict = z.string().trim().max(100).optional();
const description = z.string().trim().max(500).optional();

export const createServiceAreaSchema = z.object({
  name,
  cityOrDistrict,
  description,
  isActive: z.boolean().optional(),
}).strict();

export const updateServiceAreaSchema = z.object({
  name: name.optional(),
  cityOrDistrict: z.union([cityOrDistrict, z.literal(null)]).optional(),
  description: z.union([description, z.literal(null)]).optional(),
  isActive: z.boolean().optional(),
}).strict().refine((v) => Object.keys(v).length > 0, { message: "At least one field must be provided for update" });

export const listServiceAreasQuerySchema = z.object({
  page: positiveInteger(100000).default(1),
  limit: positiveInteger(100).default(10),
  search: z.string().trim().min(1).max(100).optional(),
  status: z.enum(["active", "inactive"]).optional(),
}).strict();

export const activeServiceAreasQuerySchema = z.object({
  page: positiveInteger(100000).default(1),
  limit: positiveInteger(100).default(10),
  search: z.string().trim().min(1).max(100).optional(),
}).strict();

export const serviceAreaIdParamSchema = z.object({
  id: z.string().regex(OBJECT_ID_PATTERN, "Service area id must be a valid MongoDB ObjectId"),
}).strict();

export const serviceAreaStatusSchema = z.object({ isActive: z.boolean() }).strict();

export type CreateServiceAreaInput = z.infer<typeof createServiceAreaSchema>;
export type UpdateServiceAreaInput = z.infer<typeof updateServiceAreaSchema>;
export type ListServiceAreasQuery = z.infer<typeof listServiceAreasQuerySchema>;
export type ActiveServiceAreasQuery = z.infer<typeof activeServiceAreasQuerySchema>;
