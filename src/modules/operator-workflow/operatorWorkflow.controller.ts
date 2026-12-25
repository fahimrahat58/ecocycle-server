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
  createOperatorSchema,
  listMyAssignmentsQuerySchema,
  listOperatorsQuerySchema,
  operatorIdParamSchema,
  reassignOperatorSchema,
  setOperatorActiveSchema,
  updateAssignmentStatusSchema,
  updateOperatorSchema,
  schedulePickupSchema,
} from "./operatorWorkflow.validation.js";

const getOperatorId = (req: Request): Types.ObjectId => {
  const operatorId = req.user?.id;
  if (!operatorId) throw new ApiError(401, "Authentication required");
  return toObjectId(operatorId, "operator id");
};

const parseCollectionRequestId = (params: unknown) => {
  const { id } = validate(collectionRequestIdParamSchema, params);
  return toObjectId(id, "collection request id");
};

const parseOperatorId = (params: unknown) => {
  const { id } = validate(operatorIdParamSchema, params);
  return toObjectId(id, "operator id");
};

// Deactivated operators must not keep operating through still-valid tokens.
export const requireActiveOperator = asyncHandler(async (req, _res, next) => {
  const operatorId = getOperatorId(req);
  await operatorWorkflowService.ensureActiveOperatorAccess(operatorId);
  next();
});

export const listAvailableOperators = asyncHandler(async (req, res) => {
  const query = validate(listOperatorsQuerySchema, req.query);
  const result = await operatorWorkflowService.listAvailableOperators(query);
  res.json({
    success: true,
    message: "Operators retrieved successfully",
    data: { operators: result.operators, pagination: result.pagination },
  });
});

export const getOperatorById = asyncHandler(async (req, res) => {
  const operatorId = parseOperatorId(req.params);
  const result = await operatorWorkflowService.getOperatorById(operatorId);
  res.json({ success: true, message: "Operator retrieved successfully", data: result });
});

export const createOperator = asyncHandler(async (req, res) => {
  const body = validate(createOperatorSchema, req.body);
  const operator = await operatorWorkflowService.createOperator(body);
  res.status(201).json({ success: true, message: "Operator created successfully", data: operator });
});

export const updateOperator = asyncHandler(async (req, res) => {
  const operatorId = parseOperatorId(req.params);
  const body = validate(updateOperatorSchema, req.body);
  const operator = await operatorWorkflowService.updateOperator(operatorId, body);
  res.json({ success: true, message: "Operator updated successfully", data: operator });
});

export const setOperatorActive = asyncHandler(async (req, res) => {
  const operatorId = parseOperatorId(req.params);
  const body = validate(setOperatorActiveSchema, req.body);
  const operator = await operatorWorkflowService.setOperatorActive(operatorId, body);
  res.json({
    success: true,
    message: body.isActive ? "Operator activated successfully" : "Operator deactivated successfully",
    data: operator,
  });
});

export const deleteOperator = asyncHandler(async (req, res) => {
  const operatorId = parseOperatorId(req.params);
  const result = await operatorWorkflowService.deleteOperator(operatorId);
  res.json({
    success: true,
    message:
      result.action === "deactivated"
        ? "Operator has existing assignment records and was deactivated instead of deleted"
        : "Operator deleted successfully",
    data: result,
  });
});

export const listOperatorAssignments = asyncHandler(async (req, res) => {
  const operatorId = parseOperatorId(req.params);
  const query = validate(listMyAssignmentsQuerySchema, req.query);
  const result = await operatorWorkflowService.listOperatorAssignmentsForAdmin(operatorId, query);
  res.json({
    success: true,
    message: "Operator assignments retrieved successfully",
    data: { assignments: result.assignments, pagination: result.pagination },
  });
});

export const assignOperator = asyncHandler(async (req, res) => {
  const requestId = parseCollectionRequestId(req.params);
  const body = validate(assignOperatorSchema, req.body);
  const assignment = await operatorWorkflowService.assignOperator(requestId, body);
  res.json({ success: true, message: "Operator assigned successfully", data: assignment });
});

export const reassignOperator = asyncHandler(async (req, res) => {
  const requestId = parseCollectionRequestId(req.params);
  const body = validate(reassignOperatorSchema, req.body);
  const assignment = await operatorWorkflowService.reassignOperator(requestId, body);
  res.json({ success: true, message: "Operator reassigned successfully", data: assignment });
});

export const listMyAssignments = asyncHandler(async (req, res) => {
  const query = validate(listMyAssignmentsQuerySchema, req.query);
  const operatorId = getOperatorId(req);
  const result = await operatorWorkflowService.listMyAssignments(operatorId, query);
  res.json({
    success: true,
    message: "Assignments retrieved successfully",
    data: { assignments: result.assignments, pagination: result.pagination },
  });
});

export const getMyAssignment = asyncHandler(async (req, res) => {
  const requestId = parseCollectionRequestId(req.params);
  const operatorId = getOperatorId(req);
  const assignment = await operatorWorkflowService.getMyAssignment(operatorId, requestId);
  res.json({ success: true, message: "Assignment retrieved successfully", data: assignment });
});

export const updateAssignmentStatus = asyncHandler(async (req, res) => {
  const requestId = parseCollectionRequestId(req.params);
  const body = validate(updateAssignmentStatusSchema, req.body);
  const operatorId = getOperatorId(req);
  const assignment = await operatorWorkflowService.updateAssignmentStatus(operatorId, requestId, body);
  res.json({ success: true, message: "Collection status updated successfully", data: assignment });
});

export const completeAssignment = asyncHandler(async (req, res) => {
  validate(completeAssignmentSchema, req.body);
  const requestId = parseCollectionRequestId(req.params);
  const operatorId = getOperatorId(req);
  const assignment = await operatorWorkflowService.completeAssignment(operatorId, requestId);
  res.json({ success: true, message: "Collection request completed successfully", data: assignment });
});


export const scheduleAssignment = asyncHandler(async (req, res) => {
  const operatorId = getOperatorId(req);
  const requestId = parseCollectionRequestId(req.params);
  const body = validate(schedulePickupSchema, req.body);
  const assignment = await operatorWorkflowService.scheduleAssignment(operatorId, requestId, body);
  res.json({ success: true, message: "Pickup scheduled successfully", data: assignment });
});
