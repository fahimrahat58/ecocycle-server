import type { HydratedDocument, QueryFilter, Types } from "mongoose";
import {
  CollectionRequest,
  RecyclingCenter,
  type IRecyclingCenter,
} from "../../models/index.js";
import { ApiError } from "../../utils/api-error.js";
import { escapeRegex } from "../../utils/validation.js";
import {
  buildPagination,
  type PaginationMetadata,
} from "../collection-requests/collectionRequest.service.js";
import type {
  ActiveRecyclingCentersQuery,
  CreateRecyclingCenterInput,
  ListRecyclingCentersQuery,
  UpdateRecyclingCenterInput,
} from "./recyclingCenter.validation.js";

type RecyclingCenterDocument = HydratedDocument<IRecyclingCenter>;

export interface RecyclingCenterResponse {
  id: string;
  name: string;
  address?: string;
  description?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface RecyclingCenterListResult {
  recyclingCenters: RecyclingCenterResponse[];
  pagination: PaginationMetadata;
}

const serialize = (
  center: RecyclingCenterDocument | (IRecyclingCenter & { _id: Types.ObjectId }),
): RecyclingCenterResponse => ({
  id: String((center as any)._id),
  name: center.name,
  ...(center.address ? { address: center.address } : {}),
  ...(center.description ? { description: center.description } : {}),
  isActive: center.isActive,
  createdAt: center.createdAt,
  updatedAt: center.updatedAt,
});

export const normalizeRecyclingCenterName = (name: string): string =>
  name.trim().replace(/\s+/g, " ").toLowerCase();

const ensureUnique = async (name: string, excludeId?: Types.ObjectId) => {
  const filter: QueryFilter<IRecyclingCenter> = {
    normalizedName: normalizeRecyclingCenterName(name),
  };
  if (excludeId) filter._id = { $ne: excludeId };
  const exists = await RecyclingCenter.exists(filter);
  if (exists) {
    throw new ApiError(409, "A recycling center with this name already exists", {
      field: "name",
    });
  }
};

export const createRecyclingCenter = async (
  input: CreateRecyclingCenterInput,
): Promise<RecyclingCenterResponse> => {
  const name = input.name.trim().replace(/\s+/g, " ");
  await ensureUnique(name);
  const center = await RecyclingCenter.create({
    name,
    normalizedName: normalizeRecyclingCenterName(name),
    ...(input.address !== undefined ? { address: input.address.trim() || undefined } : {}),
    ...(input.description !== undefined
      ? { description: input.description.trim() || undefined }
      : {}),
    isActive: input.isActive ?? true,
  });
  return serialize(center);
};

export const listRecyclingCenters = async (
  query: ListRecyclingCentersQuery,
): Promise<RecyclingCenterListResult> => {
  const filter: QueryFilter<IRecyclingCenter> = {};
  if (query.search) filter.name = { $regex: escapeRegex(query.search), $options: "i" };
  if (query.status === "active") filter.isActive = true;
  if (query.status === "inactive") filter.isActive = false;
  const skip = (query.page - 1) * query.limit;
  const [items, total] = await Promise.all([
    RecyclingCenter.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(query.limit),
    RecyclingCenter.countDocuments(filter),
  ]);
  return {
    recyclingCenters: items.map(serialize),
    pagination: buildPagination(total, query.page, query.limit),
  };
};

export const listActiveRecyclingCenters = async (
  query: ActiveRecyclingCentersQuery,
): Promise<RecyclingCenterListResult> => {
  return listRecyclingCenters({
    ...query,
    status: "active" as const,
    page: query.page,
    limit: query.limit,
  });
};

export const getRecyclingCenterById = async (
  id: Types.ObjectId,
): Promise<RecyclingCenterResponse> => {
  const center = await RecyclingCenter.findById(id);
  if (!center) throw new ApiError(404, "Recycling center not found");
  return serialize(center);
};

export const updateRecyclingCenter = async (
  id: Types.ObjectId,
  input: UpdateRecyclingCenterInput,
): Promise<RecyclingCenterResponse> => {
  const existing = await RecyclingCenter.findById(id);
  if (!existing) throw new ApiError(404, "Recycling center not found");
  if (input.name !== undefined) {
    const name = input.name.trim().replace(/\s+/g, " ");
    await ensureUnique(name, id);
    existing.name = name;
    existing.normalizedName = normalizeRecyclingCenterName(name);
  }
  if (input.address !== undefined) {
    existing.address =
      input.address === null ? undefined : input.address.trim() || undefined;
  }
  if (input.description !== undefined) {
    existing.description =
      input.description === null ? undefined : input.description.trim() || undefined;
  }
  if (input.isActive !== undefined) existing.isActive = input.isActive;
  await existing.save();
  return serialize(existing);
};

export const setRecyclingCenterStatus = async (
  id: Types.ObjectId,
  isActive: boolean,
): Promise<RecyclingCenterResponse> => {
  const center = await RecyclingCenter.findByIdAndUpdate(
    id,
    { $set: { isActive } },
    { returnDocument: "after", runValidators: true },
  );
  if (!center) throw new ApiError(404, "Recycling center not found");
  return serialize(center);
};

export const deleteRecyclingCenter = async (
  id: Types.ObjectId,
): Promise<{ action: "deleted"; recyclingCenterId: string }> => {
  const existing = await RecyclingCenter.findById(id).select("name").lean();
  if (!existing) throw new ApiError(404, "Recycling center not found");

  // Existing collection requests store the center name as a snapshot. Block
  // deletion when referenced so historical recycling records keep their data.
  const referenceCount = await CollectionRequest.countDocuments({
    "items.recyclingCenterName": {
      $regex: `^${escapeRegex(existing.name)}$`,
      $options: "i",
    },
  });
  if (referenceCount > 0) {
    throw new ApiError(
      409,
      "Recycling center cannot be deleted because existing requests reference it. Deactivate it instead.",
      { referenceCount },
    );
  }

  await RecyclingCenter.findByIdAndDelete(id);
  return { action: "deleted", recyclingCenterId: String(id) };
};
