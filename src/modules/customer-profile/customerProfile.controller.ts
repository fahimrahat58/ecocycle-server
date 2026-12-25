import type { Request } from "express";
import type { Types } from "mongoose";
import { ApiError } from "../../utils/api-error.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { toObjectId, validate } from "../../utils/validation.js";
import * as customerProfileService from "./customerProfile.service.js";
import {
  listCustomerPaymentsQuerySchema,
  listRecyclingResultsQuerySchema,
  updateAdminProfileSchema,
  updateCustomerProfileSchema,
  updateOperatorProfileSchema,
} from "./customerProfile.validation.js";

// Identity always comes from the verified JWT (req.user), never from the body,
// query or params. There is no endpoint that accepts a target user id.
const getAuthenticatedUserId = (req: Request): Types.ObjectId => {
  const userId = req.user?.id;

  if (!userId) {
    throw new ApiError(401, "Authentication required");
  }

  return toObjectId(userId, "user id");
};

export const getProfile = asyncHandler(async (req, res) => {
  const profile = await customerProfileService.getCustomerProfile(
    getAuthenticatedUserId(req),
  );

  res.json({
    success: true,
    message: "Customer profile retrieved successfully",
    data: profile,
  });
});

export const updateProfile = asyncHandler(async (req, res) => {
  const body = validate(updateCustomerProfileSchema, req.body);
  const profile = await customerProfileService.updateCustomerProfile(
    getAuthenticatedUserId(req),
    body,
  );

  res.json({
    success: true,
    message: "Customer profile updated successfully",
    data: profile,
  });
});

export const getAdminProfile = asyncHandler(async (req, res) => {
  const profile = await customerProfileService.getAdminProfile(
    getAuthenticatedUserId(req),
  );

  res.json({
    success: true,
    message: "Admin profile retrieved successfully",
    data: profile,
  });
});

export const updateAdminProfile = asyncHandler(async (req, res) => {
  const body = validate(updateAdminProfileSchema, req.body);
  const profile = await customerProfileService.updateAdminProfile(
    getAuthenticatedUserId(req),
    body,
  );

  res.json({
    success: true,
    message: "Admin profile updated successfully",
    data: profile,
  });
});

export const getOperatorProfile = asyncHandler(async (req, res) => {
  const profile = await customerProfileService.getOperatorProfile(
    getAuthenticatedUserId(req),
  );

  res.json({
    success: true,
    message: "Operator profile retrieved successfully",
    data: profile,
  });
});

export const updateOperatorProfile = asyncHandler(async (req, res) => {
  const body = validate(updateOperatorProfileSchema, req.body);
  const profile = await customerProfileService.updateOperatorProfile(
    getAuthenticatedUserId(req),
    body,
  );

  res.json({
    success: true,
    message: "Operator profile updated successfully",
    data: profile,
  });
});

export const listPayments = asyncHandler(async (req, res) => {
  const query = validate(listCustomerPaymentsQuerySchema, req.query);
  const result = await customerProfileService.listCustomerPayments(
    getAuthenticatedUserId(req),
    query,
  );

  res.json({
    success: true,
    message: "Payments retrieved successfully",
    data: { payments: result.payments, pagination: result.pagination },
  });
});

export const listRecyclingResults = asyncHandler(async (req, res) => {
  const query = validate(listRecyclingResultsQuerySchema, req.query);
  const result = await customerProfileService.listRecyclingResults(
    getAuthenticatedUserId(req),
    query,
  );

  res.json({
    success: true,
    message: "Recycling results retrieved successfully",
    data: { results: result.results, pagination: result.pagination },
  });
});
