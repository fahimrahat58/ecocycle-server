import { asyncHandler } from "../../utils/async-handler.js";
import { toObjectId, validate } from "../../utils/validation.js";
import * as recyclingCenterService from "./recyclingCenter.service.js";
import {
  activeRecyclingCentersQuerySchema,
  createRecyclingCenterSchema,
  listRecyclingCentersQuerySchema,
  recyclingCenterIdParamSchema,
  recyclingCenterStatusSchema,
  updateRecyclingCenterSchema,
} from "./recyclingCenter.validation.js";

export const listRecyclingCenters = asyncHandler(async (req, res) => {
  const query = validate(listRecyclingCentersQuerySchema, req.query);
  const result = await recyclingCenterService.listRecyclingCenters(query);
  res.json({
    success: true,
    message: "Recycling centers retrieved successfully",
    data: result,
  });
});

export const listActiveRecyclingCenters = asyncHandler(async (req, res) => {
  const query = validate(activeRecyclingCentersQuerySchema, req.query);
  const result = await recyclingCenterService.listActiveRecyclingCenters(query);
  res.json({
    success: true,
    message: "Active recycling centers retrieved successfully",
    data: result,
  });
});

export const getRecyclingCenterById = asyncHandler(async (req, res) => {
  const { id } = validate(recyclingCenterIdParamSchema, req.params);
  const center = await recyclingCenterService.getRecyclingCenterById(
    toObjectId(id, "recycling center id"),
  );
  res.json({
    success: true,
    message: "Recycling center retrieved successfully",
    data: center,
  });
});

export const createRecyclingCenter = asyncHandler(async (req, res) => {
  const body = validate(createRecyclingCenterSchema, req.body);
  const center = await recyclingCenterService.createRecyclingCenter(body);
  res.status(201).json({
    success: true,
    message: "Recycling center created successfully",
    data: center,
  });
});

export const updateRecyclingCenter = asyncHandler(async (req, res) => {
  const { id } = validate(recyclingCenterIdParamSchema, req.params);
  const body = validate(updateRecyclingCenterSchema, req.body);
  const center = await recyclingCenterService.updateRecyclingCenter(
    toObjectId(id, "recycling center id"),
    body,
  );
  res.json({
    success: true,
    message: "Recycling center updated successfully",
    data: center,
  });
});

export const setRecyclingCenterStatus = asyncHandler(async (req, res) => {
  const { id } = validate(recyclingCenterIdParamSchema, req.params);
  const body = validate(recyclingCenterStatusSchema, req.body);
  const center = await recyclingCenterService.setRecyclingCenterStatus(
    toObjectId(id, "recycling center id"),
    body.isActive,
  );
  res.json({
    success: true,
    message: body.isActive
      ? "Recycling center activated successfully"
      : "Recycling center deactivated successfully",
    data: center,
  });
});

export const deleteRecyclingCenter = asyncHandler(async (req, res) => {
  const { id } = validate(recyclingCenterIdParamSchema, req.params);
  const result = await recyclingCenterService.deleteRecyclingCenter(
    toObjectId(id, "recycling center id"),
  );
  res.json({
    success: true,
    message: "Recycling center deleted successfully",
    data: result,
  });
});
