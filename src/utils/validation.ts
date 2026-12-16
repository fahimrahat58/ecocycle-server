import { Types } from "mongoose";
import { z } from "zod";
import { ApiError } from "./api-error.js";

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

export const validate = <TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  value: unknown,
): z.infer<TSchema> => {
  const result = schema.safeParse(value);

  if (!result.success) {
    throw new ApiError(
      400,
      "Validation failed",
      result.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    );
  }

  return result.data;
};

export const toObjectId = (value: string, field = "id"): Types.ObjectId => {
  if (!OBJECT_ID_PATTERN.test(value)) {
    throw new ApiError(400, `Invalid ${field}`);
  }

  return new Types.ObjectId(value);
};

export const escapeRegex = (value: string): string => {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
};
