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

const name = z.string().trim().min(2).max(100);

const slug = z
  .string()
  .trim()
  .min(2)
  .max(120)
  .regex(
    /^[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*$/,
    "Slug must contain only letters, numbers and single hyphens",
  )
  .transform((value) => value.toLowerCase());

const description = z.string().trim().min(10).max(1000);

const acceptedWaste = z
  .array(z.string().trim().min(1).max(200))
  .min(1, "At least one accepted waste item is required")
  .max(50);

const imageUrl = z
  .string()
  .trim()
  .max(500)
  .regex(/^https?:\/\/\S+$/i, "Image URL must be a valid http(s) URL");

const pricePerUnit = z
  .number()
  .finite("Price per unit must be a finite number")
  .min(0, "Price per unit cannot be negative")
  .max(1_000_000, "Price per unit is too large")
  .nullable();

export const createCategorySchema = z
  .object({
    name,
    slug,
    description,
    acceptedWaste,
    imageUrl,
    pricePerUnit: pricePerUnit.optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

export const updateCategorySchema = z
  .object({
    name: name.optional(),
    slug: slug.optional(),
    description: description.optional(),
    acceptedWaste: acceptedWaste.optional(),
    imageUrl: imageUrl.optional(),
    pricePerUnit: pricePerUnit.optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field must be provided for update",
  });

export const listCategoriesQuerySchema = z
  .object({
    page,
    limit,
    search: search.optional(),
    status: z.enum(["active", "inactive"]).optional(),
    isActive: z.enum(["true", "false"]).optional(),
  })
  .strict()
  .refine((value) => !(value.status && value.isActive), {
    message: "Use either status or isActive, not both",
    path: ["status"],
  });

export const activeCategoriesQuerySchema = z
  .object({
    page,
    limit,
    search: search.optional(),
  })
  .strict();

export const categoryIdParamSchema = z
  .object({
    id: z
      .string()
      .regex(OBJECT_ID_PATTERN, "Category id must be a valid MongoDB ObjectId"),
  })
  .strict();

export const categoryStatusSchema = z
  .object({
    isActive: z.boolean(),
  })
  .strict();

export type CreateCategoryInput = z.infer<typeof createCategorySchema>;
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;
export type ListCategoriesQuery = z.infer<typeof listCategoriesQuerySchema>;
export type ActiveCategoriesQuery = z.infer<typeof activeCategoriesQuerySchema>;
