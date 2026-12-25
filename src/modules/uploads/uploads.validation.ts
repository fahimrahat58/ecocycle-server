import { z } from "zod";

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
// A flat character-class quantifier avoids V8 regex stack overflow on
// multi-megabyte strings (a grouped `(?:...){4}*` pattern throws
// `RangeError: Maximum call stack size exceeded` on ~7 MB base64 strings).
// Exact canonical base64 (padding) is still enforced in decodeBase64 via a
// decode/re-encode round-trip check.
const BASE64_CHARSET_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
// Base64 expands 3 bytes into 4 characters (plus up to 2 padding characters).
const MAX_UPLOAD_BASE64_CHARS = 4 * Math.ceil(MAX_UPLOAD_BYTES / 3);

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
      .max(MAX_UPLOAD_BASE64_CHARS, "File is too large. Maximum size is 5 MiB.")
      .regex(BASE64_CHARSET_PATTERN, "Content must be valid base64"),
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
