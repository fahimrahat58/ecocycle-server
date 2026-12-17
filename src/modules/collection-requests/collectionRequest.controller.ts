import type { Request } from "express";
import type { Types } from "mongoose";
import { ApiError } from "../../utils/api-error.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { toObjectId, validate } from "../../utils/validation.js";
import * as collectionRequestService from "./collectionRequest.service.js";
import {
  adminListCollectionRequestsQuerySchema,
  cancelCollectionRequestSchema,
  collectionRequestIdParamSchema,
  createCollectionRequestSchema,
  listCollectionRequestsQuerySchema,
} from "./collectionRequest.validation.js";

const getCustomerId = (req: Request): Types.ObjectId => {
  const customerId = req.user?.id;

  if (!customerId) {
    throw new ApiError(401, "Authentication required");
  }

  return toObjectId(customerId, "customer id");
};

const parseCollectionRequestId = (params: unknown) => {
  const { id } = validate(collectionRequestIdParamSchema, params);
  return toObjectId(id, "collection request id");
};

export const createCollectionRequest = asyncHandler(async (req, res) => {
  const body = validate(createCollectionRequestSchema, req.body);
  const customerId = getCustomerId(req);
  const categoryId = toObjectId(body.wasteCategory, "category id");
  const request = await collectionRequestService.createCollectionRequest(
    customerId,
    categoryId,
    body,
  );

  res.status(201).json({
    success: true,
    message: "Collection request created successfully",
    data: request,
  });
});

export const listCollectionRequests = asyncHandler(async (req, res) => {
  const query = validate(listCollectionRequestsQuerySchema, req.query);
  const customerId = getCustomerId(req);
  const result = await collectionRequestService.listCollectionRequests(
    customerId,
    query,
  );

  res.json({
    success: true,
    message: "Collection requests retrieved successfully",
    data: {
      collectionRequests: result.collectionRequests,
      pagination: result.pagination,
    },
  });
});

export const getCollectionRequestById = asyncHandler(async (req, res) => {
  const id = parseCollectionRequestId(req.params);
  const customerId = getCustomerId(req);
  const request =
    await collectionRequestService.getCollectionRequestById(customerId, id);

  res.json({
    success: true,
    message: "Collection request retrieved successfully",
    data: request,
  });
});

export const cancelCollectionRequest = asyncHandler(async (req, res) => {
  validate(cancelCollectionRequestSchema, req.body);
  const id = parseCollectionRequestId(req.params);
  const customerId = getCustomerId(req);
  const request = await collectionRequestService.cancelCollectionRequest(
    customerId,
    id,
  );

  res.json({
    success: true,
    message: "Collection request cancelled successfully",
    data: request,
  });
});

export const listCollectionRequestsForAdmin = asyncHandler(async (req, res) => {
  const query = validate(adminListCollectionRequestsQuerySchema, req.query);
  const result = await collectionRequestService.listCollectionRequestsForAdmin(query);

  res.json({
    success: true,
    message: "Collection requests retrieved successfully",
    data: {
      collectionRequests: result.collectionRequests,
      pagination: result.pagination,
    },
  });
});

export const getCollectionRequestByIdForAdmin = asyncHandler(async (req, res) => {
  const id = parseCollectionRequestId(req.params);
  const request = await collectionRequestService.getCollectionRequestByIdForAdmin(id);

  res.json({
    success: true,
    message: "Collection request retrieved successfully",
    data: request,
  });
});
