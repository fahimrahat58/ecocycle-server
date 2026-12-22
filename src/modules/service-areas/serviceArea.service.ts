import type { HydratedDocument, QueryFilter, Types } from "mongoose";
import { CollectionRequest, ServiceArea, type IServiceArea } from "../../models/index.js";
import { ApiError } from "../../utils/api-error.js";
import { escapeRegex } from "../../utils/validation.js";
import { buildPagination, type PaginationMetadata } from "../collection-requests/collectionRequest.service.js";
import type { ActiveServiceAreasQuery, CreateServiceAreaInput, ListServiceAreasQuery, UpdateServiceAreaInput } from "./serviceArea.validation.js";

type ServiceAreaDocument = HydratedDocument<IServiceArea>;

export interface ServiceAreaResponse {
  id: string;
  name: string;
  cityOrDistrict?: string;
  description?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ServiceAreaListResult {
  serviceAreas: ServiceAreaResponse[];
  pagination: PaginationMetadata;
}

const serialize = (area: ServiceAreaDocument | (IServiceArea & { _id: Types.ObjectId })): ServiceAreaResponse => ({
  id: String((area as any)._id),
  name: area.name,
  ...(area.cityOrDistrict ? { cityOrDistrict: area.cityOrDistrict } : {}),
  ...(area.description ? { description: area.description } : {}),
  isActive: area.isActive,
  createdAt: area.createdAt,
  updatedAt: area.updatedAt,
});

const normalizeName = (name: string) => name.trim().replace(/\s+/g, " ");

const ensureUnique = async (name: string, excludeId?: Types.ObjectId) => {
  const normalizedName = normalizeName(name).toLowerCase();
  const filter: QueryFilter<IServiceArea> = { normalizedName };
  if (excludeId) filter._id = { $ne: excludeId };
  const exists = await ServiceArea.exists(filter);
  if (exists) throw new ApiError(409, "A service area with this name already exists", { field: "name" });
};

export const createServiceArea = async (input: CreateServiceAreaInput): Promise<ServiceAreaResponse> => {
  const name = normalizeName(input.name);
  await ensureUnique(name);
  const area = await ServiceArea.create({
    name,
    normalizedName: name.toLowerCase(),
    ...(input.cityOrDistrict !== undefined
      ? { cityOrDistrict: input.cityOrDistrict.trim() || undefined }
      : {}),
    ...(input.description !== undefined ? { description: input.description.trim() || undefined } : {}),
    isActive: input.isActive ?? true,
  });
  return serialize(area);
};

export const listServiceAreas = async (query: ListServiceAreasQuery): Promise<ServiceAreaListResult> => {
  const filter: QueryFilter<IServiceArea> = {};
  if (query.search) filter.name = { $regex: escapeRegex(query.search), $options: "i" };
  if (query.status === "active") filter.isActive = true;
  if (query.status === "inactive") filter.isActive = false;
  const skip = (query.page - 1) * query.limit;
  const [items, total] = await Promise.all([
    ServiceArea.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(query.limit),
    ServiceArea.countDocuments(filter),
  ]);
  return { serviceAreas: items.map(serialize), pagination: buildPagination(total, query.page, query.limit) };
};

export const listActiveServiceAreas = async (query: ActiveServiceAreasQuery): Promise<ServiceAreaListResult> => {
  return listServiceAreas({ ...query, status: "active" as const, page: query.page, limit: query.limit });
};

export const getServiceAreaById = async (id: Types.ObjectId): Promise<ServiceAreaResponse> => {
  const area = await ServiceArea.findById(id);
  if (!area) throw new ApiError(404, "Service area not found");
  return serialize(area);
};

export const updateServiceArea = async (id: Types.ObjectId, input: UpdateServiceAreaInput): Promise<ServiceAreaResponse> => {
  const existing = await ServiceArea.findById(id);
  if (!existing) throw new ApiError(404, "Service area not found");
  if (input.name !== undefined) {
    const name = normalizeName(input.name);
    await ensureUnique(name, id);
    existing.name = name;
    existing.normalizedName = name.toLowerCase();
  }
  if (input.cityOrDistrict !== undefined) {
    existing.cityOrDistrict =
      input.cityOrDistrict === null ? undefined : (input.cityOrDistrict.trim() || undefined);
  }
  if (input.description !== undefined) {
    existing.description = input.description === null ? undefined : (input.description.trim() || undefined);
  }
  if (input.isActive !== undefined) existing.isActive = input.isActive;
  await existing.save();
  return serialize(existing);
};

export const setServiceAreaStatus = async (id: Types.ObjectId, isActive: boolean): Promise<ServiceAreaResponse> => {
  const area = await ServiceArea.findByIdAndUpdate(id, { $set: { isActive } }, { returnDocument: "after", runValidators: true });
  if (!area) throw new ApiError(404, "Service area not found");
  return serialize(area);
};

export const deleteServiceArea = async (id: Types.ObjectId): Promise<{ action: "deleted"; serviceAreaId: string }> => {
  const existing = await ServiceArea.findById(id).select("_id").lean();
  if (!existing) throw new ApiError(404, "Service area not found");
  const referenceCount = await CollectionRequest.countDocuments({ serviceArea: id });
  if (referenceCount > 0) {
    throw new ApiError(409, "Service area cannot be deleted because existing collection requests reference it. Deactivate it instead.", { referenceCount });
  }
  await ServiceArea.findByIdAndDelete(id);
  return { action: "deleted", serviceAreaId: String(id) };
};
