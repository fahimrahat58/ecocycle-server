import type { Request } from "express";
import type { Types } from "mongoose";
import { ApiError } from "../../utils/api-error.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { toObjectId, validate } from "../../utils/validation.js";
import * as customerProfileService from "./customerProfile.service.js";
import {
  listCustomerPaymentsQuerySchema,
  listRecyclingResultsQuerySchema,
  updateCustomerProfileSchema,
} from "./customerProfile.validation.js";

const getCustomerId = (req: Request): Types.ObjectId => {
  const customerId = req.user?.id;

  if (!customerId) {
    throw new ApiError(401, "Authentication required");
  }

  return toObjectId(customerId, "customer id");
};

export const getProfile = asyncHandler(async (req, res) => {
  const profile = await customerProfileService.getCustomerProfile(
    getCustomerId(req),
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
    getCustomerId(req),
    body,
  );

  res.json({
    success: true,
    message: "Customer profile updated successfully",
    data: profile,
  });
});

export const listPayments = asyncHandler(async (req, res) => {
  const query = validate(listCustomerPaymentsQuerySchema, req.query);
  const result = await customerProfileService.listCustomerPayments(
    getCustomerId(req),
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
    getCustomerId(req),
    query,
  );

  res.json({
    success: true,
    message: "Recycling results retrieved successfully",
    data: { results: result.results, pagination: result.pagination },
  });
});
