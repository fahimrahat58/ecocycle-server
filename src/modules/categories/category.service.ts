import type { HydratedDocument, QueryFilter, Types } from "mongoose";
import {
  CollectionRequest,
  WasteCategory,
  type IWasteCategory,
} from "../../models/index.js";
import { ApiError } from "../../utils/api-error.js";
import { isDuplicateKeyError } from "../../utils/mongo-error.js";
import { escapeRegex } from "../../utils/validation.js";
import type {
  ActiveCategoriesQuery,
  CreateCategoryInput,
  ListCategoriesQuery,
  UpdateCategoryInput,
} from "./category.validation.js";

type CategoryDocument = HydratedDocument<IWasteCategory>;

export interface CategoryResponse {
  id: string;
  name: string;
  slug: string;
  description: string;
  acceptedWaste: string[];
  imageUrl: string;
  pricePerUnit: number | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaginationMetadata {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrevious: boolean;
}

export interface CategoryListResult {
  categories: CategoryResponse[];
  pagination: PaginationMetadata;
}

export interface DeleteCategoryResult {
  action: "deleted" | "deactivated";
  referenceCount: number;
  category: CategoryResponse | null;
}

const serializeCategory = (category: CategoryDocument): CategoryResponse => ({
  id: String(category._id),
  name: category.name,
  slug: category.slug,
  description: category.description,
  acceptedWaste: category.acceptedWaste,
  imageUrl: category.imageUrl,
  pricePerUnit: typeof category.pricePerUnit === "number" && Number.isFinite(category.pricePerUnit) ? category.pricePerUnit : null,
  isActive: category.isActive,
  createdAt: category.createdAt,
  updatedAt: category.updatedAt,
});

const buildPagination = (
  total: number,
  page: number,
  limit: number,
): PaginationMetadata => {
  const totalPages = Math.max(1, Math.ceil(total / limit));

  return {
    page,
    limit,
    total,
    totalPages,
    hasNext: page < totalPages,
    hasPrevious: page > 1,
  };
};

const duplicateCategoryError = (): ApiError =>
  new ApiError(409, "A category with this name or slug already exists", {
    field: "name or slug",
  });

const ensureUnique = async (
  name?: string,
  slug?: string,
  excludeId?: Types.ObjectId,
): Promise<void> => {
  const conditions: QueryFilter<IWasteCategory>[] = [];
  const exclusion = excludeId ? { _id: { $ne: excludeId } } : {};

  if (name) {
    conditions.push({
      ...exclusion,
      name: { $regex: `^${escapeRegex(name)}$`, $options: "i" },
    });
  }

  if (slug) {
    conditions.push({ ...exclusion, slug: slug.toLowerCase() });
  }

  if (conditions.length === 0) {
    return;
  }

  const existing = await WasteCategory.exists({ $or: conditions });

  if (existing) {
    throw duplicateCategoryError();
  }
};

const resolveActiveFilter = (
  query: ListCategoriesQuery,
): boolean | undefined => {
  if (query.status === "active") return true;
  if (query.status === "inactive") return false;
  if (query.isActive === "true") return true;
  if (query.isActive === "false") return false;
  return undefined;
};

export const createCategory = async (
  input: CreateCategoryInput,
): Promise<CategoryResponse> => {
  await ensureUnique(input.name, input.slug);

  try {
    const category = await WasteCategory.create({
      name: input.name,
      slug: input.slug,
      description: input.description,
      acceptedWaste: input.acceptedWaste,
      imageUrl: input.imageUrl,
      ...(input.pricePerUnit !== undefined ? { pricePerUnit: input.pricePerUnit } : {}),
      isActive: input.isActive ?? true,
    });

    return serializeCategory(category);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw duplicateCategoryError();
    }

    throw error;
  }
};

export const listCategories = async (
  query: ListCategoriesQuery,
): Promise<CategoryListResult> => {
  const filter: QueryFilter<IWasteCategory> = {};

  if (query.search) {
    filter.name = { $regex: escapeRegex(query.search), $options: "i" };
  }

  const isActive = resolveActiveFilter(query);
  if (isActive !== undefined) {
    filter.isActive = isActive;
  }

  const skip = (query.page - 1) * query.limit;

  const [categories, total] = await Promise.all([
    WasteCategory.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(query.limit),
    WasteCategory.countDocuments(filter),
  ]);

  return {
    categories: categories.map(serializeCategory),
    pagination: buildPagination(total, query.page, query.limit),
  };
};

export const listActiveCategories = async (
  query: ActiveCategoriesQuery,
): Promise<CategoryListResult> => {
  return listCategories({ ...query, status: "active" as const });
};

export const getCategoryById = async (
  id: Types.ObjectId,
  options: { activeOnly?: boolean } = {},
): Promise<CategoryResponse> => {
  const filter: QueryFilter<IWasteCategory> = { _id: id };

  if (options.activeOnly) {
    filter.isActive = true;
  }

  const category = await WasteCategory.findOne(filter);

  if (!category) {
    throw new ApiError(404, "Category not found");
  }

  return serializeCategory(category);
};

export const updateCategory = async (
  id: Types.ObjectId,
  input: UpdateCategoryInput,
): Promise<CategoryResponse> => {
  const existing = await WasteCategory.findById(id).select("_id");

  if (!existing) {
    throw new ApiError(404, "Category not found");
  }

  await ensureUnique(input.name, input.slug, id);

  const update: Partial<IWasteCategory> = {};

  if (input.name !== undefined) update.name = input.name;
  if (input.slug !== undefined) update.slug = input.slug;
  if (input.description !== undefined) update.description = input.description;
  if (input.acceptedWaste !== undefined) {
    update.acceptedWaste = input.acceptedWaste;
  }
  if (input.imageUrl !== undefined) update.imageUrl = input.imageUrl;
  if (input.pricePerUnit !== undefined) update.pricePerUnit = input.pricePerUnit;
  if (input.isActive !== undefined) update.isActive = input.isActive;

  if (Object.keys(update).length === 0) {
    throw new ApiError(400, "No valid fields were provided for update");
  }

  try {
    const category = await WasteCategory.findByIdAndUpdate(
      id,
      { $set: update },
      { returnDocument: "after", runValidators: true, context: "query" },
    );

    if (!category) {
      throw new ApiError(404, "Category not found");
    }

    return serializeCategory(category);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw duplicateCategoryError();
    }

    throw error;
  }
};

export const setCategoryStatus = async (
  id: Types.ObjectId,
  isActive: boolean,
): Promise<CategoryResponse> => {
  const category = await WasteCategory.findByIdAndUpdate(
    id,
    { $set: { isActive } },
    { returnDocument: "after", runValidators: true },
  );

  if (!category) {
    throw new ApiError(404, "Category not found");
  }

  return serializeCategory(category);
};

export const deleteCategory = async (
  id: Types.ObjectId,
): Promise<DeleteCategoryResult> => {
  const category = await WasteCategory.findById(id);

  if (!category) {
    throw new ApiError(404, "Category not found");
  }

  // Count both the legacy primary category field and multi-category request
  // items. A category referenced only by an item must be deactivated (not
  // hard-deleted) so historical requests keep their saved category data.
  const referenceCount = await CollectionRequest.countDocuments({
    $or: [{ wasteCategory: id }, { "items.wasteCategory": id }],
  });

  if (referenceCount > 0) {
    if (category.isActive) {
      category.isActive = false;
      await category.save();
    }

    return {
      action: "deactivated",
      referenceCount,
      category: serializeCategory(category),
    };
  }

  await WasteCategory.deleteOne({ _id: id });

  return {
    action: "deleted",
    referenceCount: 0,
    category: null,
  };
};
