import type { Request } from "express";
import type { Types } from "mongoose";
import { ApiError } from "../../utils/api-error.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { toObjectId } from "../../utils/validation.js";
import * as analyticsService from "./analytics.service.js";
import * as operatorWorkflowService from "../operator-workflow/operatorWorkflow.service.js";

const getUserId = (req: Request): Types.ObjectId => {
  const userId = req.user?.id;

  if (!userId) {
    throw new ApiError(401, "Authentication required");
  }

  return toObjectId(userId, "user id");
};

export const getAdminAnalytics = asyncHandler(async (_req, res) => {
  const data = await analyticsService.getAdminAnalytics();

  res.json({
    success: true,
    message: "Admin analytics retrieved successfully",
    data,
  });
});

export const getCustomerAnalytics = asyncHandler(async (req, res) => {
  const data = await analyticsService.getCustomerAnalytics(getUserId(req));

  res.json({
    success: true,
    message: "Customer analytics retrieved successfully",
    data,
  });
});

export const getOperatorAnalytics = asyncHandler(async (req, res) => {
  const operatorId = getUserId(req);
  // Inactive operators must not be able to keep reading operator analytics.
  await operatorWorkflowService.ensureActiveOperatorAccess(operatorId);
  const data = await analyticsService.getOperatorAnalytics(operatorId);

  res.json({
    success: true,
    message: "Operator analytics retrieved successfully",
    data,
  });
});
