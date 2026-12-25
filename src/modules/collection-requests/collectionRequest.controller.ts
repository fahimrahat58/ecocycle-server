import type { Request } from "express";
import type { Types } from "mongoose";
import { ApiError } from "../../utils/api-error.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { toObjectId, validate } from "../../utils/validation.js";
import * as collectionRequestService from "./collectionRequest.service.js";
import {
  adminListCollectionRequestsQuerySchema,
  approveCollectionRequestSchema,
  calculateFeeSchema,
  cancelCollectionRequestSchema,
  collectionRequestIdParamSchema,
  createCollectionRequestSchema,
  listCollectionRequestsQuerySchema,
  processItemsSchema,
  recordCollectionSchema,
  rejectCollectionRequestSchema,
} from "./collectionRequest.validation.js";

const getCustomerId = (req: Request): Types.ObjectId => {
  const customerId = req.user?.id;
  if (!customerId) throw new ApiError(401, "Authentication required");
  return toObjectId(customerId, "customer id");
};

const getAdminId = (req: Request): Types.ObjectId => {
  const adminId = req.user?.id;
  if (!adminId) throw new ApiError(401, "Authentication required");
  return toObjectId(adminId, "admin id");
};

const getOperatorId = (req: Request): Types.ObjectId => {
  const operatorId = req.user?.id;
  if (!operatorId) throw new ApiError(401, "Authentication required");
  return toObjectId(operatorId, "operator id");
};

const parseCollectionRequestId = (params: unknown) => {
  const { id } = validate(collectionRequestIdParamSchema, params);
  return toObjectId(id, "collection request id");
};

export const createCollectionRequest = asyncHandler(async (req, res) => {
  const body = validate(createCollectionRequestSchema, req.body);
  const customerId = getCustomerId(req);
  const primaryCategoryId = toObjectId(body.wasteCategory ?? body.items?.[0]?.wasteCategory ?? "", "category id");
  const request = await collectionRequestService.createCollectionRequest(customerId, primaryCategoryId, body);
  res.status(201).json({ success: true, message: "Collection request created successfully", data: request });
});

export const listCollectionRequests = asyncHandler(async (req, res) => {
  const query = validate(listCollectionRequestsQuerySchema, req.query);
  const customerId = getCustomerId(req);
  const result = await collectionRequestService.listCollectionRequests(customerId, query);
  res.json({
    success: true,
    message: "Collection requests retrieved successfully",
    data: { collectionRequests: result.collectionRequests, pagination: result.pagination },
  });
});

export const getCollectionRequestById = asyncHandler(async (req, res) => {
  const id = parseCollectionRequestId(req.params);
  const customerId = getCustomerId(req);
  const request = await collectionRequestService.getCollectionRequestById(customerId, id);
  res.json({ success: true, message: "Collection request retrieved successfully", data: request });
});

export const cancelCollectionRequest = asyncHandler(async (req, res) => {
  validate(cancelCollectionRequestSchema, req.body);
  const id = parseCollectionRequestId(req.params);
  const customerId = getCustomerId(req);
  const request = await collectionRequestService.cancelCollectionRequest(customerId, id);
  res.json({ success: true, message: "Collection request cancelled successfully", data: request });
});

export const listCollectionRequestsForAdmin = asyncHandler(async (req, res) => {
  const query = validate(adminListCollectionRequestsQuerySchema, req.query);
  const result = await collectionRequestService.listCollectionRequestsForAdmin(query);
  res.json({
    success: true,
    message: "Collection requests retrieved successfully",
    data: { collectionRequests: result.collectionRequests, pagination: result.pagination },
  });
});

export const getCollectionRequestByIdForAdmin = asyncHandler(async (req, res) => {
  const id = parseCollectionRequestId(req.params);
  const request = await collectionRequestService.getCollectionRequestByIdForAdmin(id);
  res.json({ success: true, message: "Collection request retrieved successfully", data: request });
});

export const approveCollectionRequest = asyncHandler(async (req, res) => {
  const id = parseCollectionRequestId(req.params);
  const body = validate(approveCollectionRequestSchema, req.body);
  const adminId = getAdminId(req);
  const request = await collectionRequestService.approveCollectionRequest(id, adminId, body);
  res.json({ success: true, message: "Collection request approved successfully", data: request });
});

export const rejectCollectionRequest = asyncHandler(async (req, res) => {
  const id = parseCollectionRequestId(req.params);
  const body = validate(rejectCollectionRequestSchema, req.body);
  const adminId = getAdminId(req);
  const request = await collectionRequestService.rejectCollectionRequest(id, adminId, body);
  res.json({ success: true, message: "Collection request rejected successfully", data: request });
});

export const recordCollectedWeights = asyncHandler(async (req, res) => {
  const id = parseCollectionRequestId(req.params);
  const body = validate(recordCollectionSchema, req.body);
  const actorId = req.user?.id ? toObjectId(req.user.id, "user id") : getAdminId(req);
  const role = (req.user?.role === "OPERATOR" ? "OPERATOR" : "ADMIN") as "ADMIN" | "OPERATOR";
  const request = await collectionRequestService.recordCollectedWeights(id, actorId, role, body);
  res.json({ success: true, message: "Collected weights recorded successfully", data: request });
});

export const processCollectionItems = asyncHandler(async (req, res) => {
  const id = parseCollectionRequestId(req.params);
  const body = validate(processItemsSchema, req.body);
  const actorId = req.user?.id ? toObjectId(req.user.id, "user id") : getAdminId(req);
  const role = (req.user?.role === "OPERATOR" ? "OPERATOR" : "ADMIN") as "ADMIN" | "OPERATOR";
  const request = await collectionRequestService.processCollectionItems(id, actorId, body, role);
  res.json({ success: true, message: "Collection items processed successfully", data: request });
});

export const calculateCollectionFee = asyncHandler(async (req, res) => {
  const id = parseCollectionRequestId(req.params);
  validate(calculateFeeSchema, req.body);
  const adminId = getAdminId(req);
  const request = await collectionRequestService.calculateRequestFee(id, adminId);
  res.json({ success: true, message: "Collection fee calculated successfully", data: request });
});

export const calculateAssignmentFee = asyncHandler(async (req, res) => {
  const id = parseCollectionRequestId(req.params);
  validate(calculateFeeSchema, req.body);
  const operatorId = getOperatorId(req);
  const request = await collectionRequestService.calculateAssignmentFee(id, operatorId);
  res.json({ success: true, message: "Final fee confirmed and customer notified", data: request });
});

export const completeCollectionRequest = asyncHandler(async (req, res) => {
  const id = parseCollectionRequestId(req.params);
  const actorId = req.user?.id ? toObjectId(req.user.id, "user id") : getAdminId(req);
  const role = (req.user?.role === "OPERATOR" ? "OPERATOR" : "ADMIN") as "ADMIN" | "OPERATOR";
  const request = await collectionRequestService.completeCollectionRequest(id, actorId, role);
  res.json({ success: true, message: "Collection request completed successfully", data: request });
});
