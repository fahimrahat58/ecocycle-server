import type { Request } from "express";
import { ApiError } from "../../utils/api-error.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { toObjectId, validate } from "../../utils/validation.js";
import * as uploadsService from "./uploads.service.js";
import {
  createUploadSchema,
  listUploadsQuerySchema,
  uploadIdParamSchema,
} from "./uploads.validation.js";

const getActor = (req: Request): { id: string; role: string } => {
  if (!req.user) {
    throw new ApiError(401, "Authentication required");
  }

  return { id: req.user.id, role: req.user.role };
};

export const createUpload = asyncHandler(async (req, res) => {
  const body = validate(createUploadSchema, req.body);
  const upload = await uploadsService.createUpload(getActor(req), body);

  res.status(201).json({
    success: true,
    message: "Upload created successfully",
    data: { upload },
  });
});

export const listUploads = asyncHandler(async (req, res) => {
  const query = validate(listUploadsQuerySchema, req.query);
  const result = await uploadsService.listUploads(getActor(req), query);

  res.json({
    success: true,
    message: "Uploads retrieved successfully",
    data: { uploads: result.uploads, pagination: result.pagination },
  });
});

export const deleteUpload = asyncHandler(async (req, res) => {
  const { id } = validate(uploadIdParamSchema, req.params);
  const result = await uploadsService.deleteUpload(
    toObjectId(id, "upload id"),
    getActor(req),
  );

  res.json({
    success: true,
    message: "Upload deleted successfully",
    data: result,
  });
});
