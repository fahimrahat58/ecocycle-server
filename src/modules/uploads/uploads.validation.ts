import { z } from "zod";

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
const BASE64_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const positiveInteger = (max: number) =>
  z.preprocess(
    (value) => {
      if (typeof value !== "string" || !/^\d+$/.test(value)) return value;
      return Number(value);
    },
    z.number().int().min(1).max(max),
  );

export const createUploadSchema = z
  .object({
    fileName: z.string().trim().min(1).max(200),
    mimeType: z.enum([
      "image/jpeg",
      "image/png",
      "image/webp",
      "application/pdf",
    ]),
    contentBase64: z
      .string()
      .min(1, "Content cannot be empty")
      .regex(BASE64_PATTERN, "Content must be valid base64"),
    relatedRequestId: z
      .string()
      .regex(OBJECT_ID_PATTERN, "Related request id must be a valid MongoDB ObjectId")
      .optional(),
  })
  .strict();

export const listUploadsQuerySchema = z
  .object({
    page: positiveInteger(100000).default(1),
    limit: positiveInteger(100).default(10),
    relatedRequestId: z
      .string()
      .regex(OBJECT_ID_PATTERN, "Related request id must be a valid MongoDB ObjectId")
      .optional(),
  })
  .strict();

export const uploadIdParamSchema = z
  .object({
    id: z.string().regex(OBJECT_ID_PATTERN, "Upload id must be a valid MongoDB ObjectId"),
  })
  .strict();

export type CreateUploadInput = z.infer<typeof createUploadSchema>;
export type ListUploadsQuery = z.infer<typeof listUploadsQuerySchema>;
