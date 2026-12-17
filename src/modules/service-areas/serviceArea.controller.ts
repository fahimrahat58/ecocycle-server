import { asyncHandler } from "../../utils/async-handler.js";
import { toObjectId, validate } from "../../utils/validation.js";
import * as serviceAreaService from "./serviceArea.service.js";
import {
  activeServiceAreasQuerySchema,
  createServiceAreaSchema,
  listServiceAreasQuerySchema,
  serviceAreaIdParamSchema,
  serviceAreaStatusSchema,
  updateServiceAreaSchema,
} from "./serviceArea.validation.js";

export const listServiceAreas = asyncHandler(async (req, res) => {
  const query = validate(listServiceAreasQuerySchema, req.query);
  const result = await serviceAreaService.listServiceAreas(query);
  res.json({ success: true, message: "Service areas retrieved successfully", data: result });
});

export const listActiveServiceAreas = asyncHandler(async (req, res) => {
  const query = validate(activeServiceAreasQuerySchema, req.query);
  const result = await serviceAreaService.listActiveServiceAreas(query);
  res.json({ success: true, message: "Active service areas retrieved successfully", data: result });
});

export const getServiceAreaById = asyncHandler(async (req, res) => {
  const { id } = validate(serviceAreaIdParamSchema, req.params);
  const area = await serviceAreaService.getServiceAreaById(toObjectId(id, "service area id"));
  res.json({ success: true, message: "Service area retrieved successfully", data: area });
});

export const createServiceArea = asyncHandler(async (req, res) => {
  const body = validate(createServiceAreaSchema, req.body);
  const area = await serviceAreaService.createServiceArea(body);
  res.status(201).json({ success: true, message: "Service area created successfully", data: area });
});

export const updateServiceArea = asyncHandler(async (req, res) => {
  const { id } = validate(serviceAreaIdParamSchema, req.params);
  const body = validate(updateServiceAreaSchema, req.body);
  const area = await serviceAreaService.updateServiceArea(toObjectId(id, "service area id"), body);
  res.json({ success: true, message: "Service area updated successfully", data: area });
});

export const setServiceAreaStatus = asyncHandler(async (req, res) => {
  const { id } = validate(serviceAreaIdParamSchema, req.params);
  const body = validate(serviceAreaStatusSchema, req.body);
  const area = await serviceAreaService.setServiceAreaStatus(toObjectId(id, "service area id"), body.isActive);
  res.json({ success: true, message: body.isActive ? "Service area activated successfully" : "Service area deactivated successfully", data: area });
});

export const deleteServiceArea = asyncHandler(async (req, res) => {
  const { id } = validate(serviceAreaIdParamSchema, req.params);
  const result = await serviceAreaService.deleteServiceArea(toObjectId(id, "service area id"));
  res.json({ success: true, message: "Service area deleted successfully", data: result });
});
