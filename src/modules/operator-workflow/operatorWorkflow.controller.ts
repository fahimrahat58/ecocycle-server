import type { Request } from "express";
import type { Types } from "mongoose";
import { ApiError } from "../../utils/api-error.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { toObjectId, validate } from "../../utils/validation.js";
import * as operatorWorkflowService from "./operatorWorkflow.service.js";
import {
  assignOperatorSchema,
  collectionRequestIdParamSchema,
  completeAssignmentSchema,
  listMyAssignmentsQuerySchema,
  listOperatorsQuerySchema,
  reassignOperatorSchema,
  updateAssignmentStatusSchema,
} from "./operatorWorkflow.validation.js";

const getOperatorId = (req: Request): Types.ObjectId => {
  const operatorId = req.user?.id;

  if (!operatorId) {
    throw new ApiError(401, "Authentication required");
  }

  return toObjectId(operatorId, "operator id");
};

const parseCollectionRequestId = (params: unknown) => {
  const { id } = validate(collectionRequestIdParamSchema, params);
  return toObjectId(id, "collection request id");
};

export const listAvailableOperators = asyncHandler(async (req, res) => {
  const query = validate(listOperatorsQuerySchema, req.query);
  const result = await operatorWorkflowService.listAvailableOperators(query);

  res.json({
    success: true,
    message: "Operators retrieved successfully",
    data: {
      operators: result.operators,
      pagination: result.pagination,
    },
  });
});

export const assignOperator = asyncHandler(async (req, res) => {
  const requestId = parseCollectionRequestId(req.params);
  const body = validate(assignOperatorSchema, req.body);
  const assignment = await operatorWorkflowService.assignOperator(
    requestId,
    body,
  );

  res.json({
    success: true,
    message: "Operator assigned successfully",
    data: assignment,
  });
});

export const reassignOperator = asyncHandler(async (req, res) => {
  const requestId = parseCollectionRequestId(req.params);
  const body = validate(reassignOperatorSchema, req.body);
  const assignment = await operatorWorkflowService.reassignOperator(
    requestId,
    body,
  );

  res.json({
    success: true,
    message: "Operator reassigned successfully",
    data: assignment,
  });
});

export const listMyAssignments = asyncHandler(async (req, res) => {
  const query = validate(listMyAssignmentsQuerySchema, req.query);
  const operatorId = getOperatorId(req);
  const result = await operatorWorkflowService.listMyAssignments(
    operatorId,
    query,
  );

  res.json({
    success: true,
    message: "Assignments retrieved successfully",
    data: {
      assignments: result.assignments,
      pagination: result.pagination,
    },
  });
});

export const getMyAssignment = asyncHandler(async (req, res) => {
  const requestId = parseCollectionRequestId(req.params);
  const operatorId = getOperatorId(req);
  const assignment = await operatorWorkflowService.getMyAssignment(
    operatorId,
    requestId,
  );

  res.json({
    success: true,
    message: "Assignment retrieved successfully",
    data: assignment,
  });
});

export const updateAssignmentStatus = asyncHandler(async (req, res) => {
  const requestId = parseCollectionRequestId(req.params);
  const body = validate(updateAssignmentStatusSchema, req.body);
  const operatorId = getOperatorId(req);
  const assignment = await operatorWorkflowService.updateAssignmentStatus(
    operatorId,
    requestId,
    body,
  );

  res.json({
    success: true,
    message: "Collection status updated successfully",
    data: assignment,
  });
});

export const completeAssignment = asyncHandler(async (req, res) => {
  validate(completeAssignmentSchema, req.body);
  const requestId = parseCollectionRequestId(req.params);
  const operatorId = getOperatorId(req);
  const assignment = await operatorWorkflowService.completeAssignment(
    operatorId,
    requestId,
  );

  res.json({
    success: true,
    message: "Collection marked as collected successfully",
    data: assignment,
  });
});
