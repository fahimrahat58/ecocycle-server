import { asyncHandler } from "../../utils/async-handler.js";
import { toObjectId, validate } from "../../utils/validation.js";
import * as categoryService from "./category.service.js";
import {
  activeCategoriesQuerySchema,
  categoryIdParamSchema,
  categoryStatusSchema,
  createCategorySchema,
  listCategoriesQuerySchema,
  updateCategorySchema,
} from "./category.validation.js";

const parseCategoryId = (params: unknown) => {
  const { id } = validate(categoryIdParamSchema, params);
  return toObjectId(id, "category id");
};

export const createCategory = asyncHandler(async (req, res) => {
  const body = validate(createCategorySchema, req.body);
  const category = await categoryService.createCategory(body);

  res.status(201).json({
    success: true,
    message: "Category created successfully",
    data: category,
  });
});

export const listCategories = asyncHandler(async (req, res) => {
  const query = validate(listCategoriesQuerySchema, req.query);
  const result = await categoryService.listCategories(query);

  res.json({
    success: true,
    message: "Categories retrieved successfully",
    data: {
      categories: result.categories,
      pagination: result.pagination,
    },
  });
});

export const listActiveCategories = asyncHandler(async (req, res) => {
  const query = validate(activeCategoriesQuerySchema, req.query);
  const result = await categoryService.listActiveCategories(query);

  res.json({
    success: true,
    message: "Active categories retrieved successfully",
    data: {
      categories: result.categories,
      pagination: result.pagination,
    },
  });
});

export const getCategoryById = asyncHandler(async (req, res) => {
  const id = parseCategoryId(req.params);
  const category = await categoryService.getCategoryById(id);

  res.json({
    success: true,
    message: "Category retrieved successfully",
    data: category,
  });
});

export const getPublicCategoryById = asyncHandler(async (req, res) => {
  const id = parseCategoryId(req.params);
  const category = await categoryService.getCategoryById(id, {
    activeOnly: true,
  });

  res.json({
    success: true,
    message: "Category retrieved successfully",
    data: category,
  });
});

export const updateCategory = asyncHandler(async (req, res) => {
  const id = parseCategoryId(req.params);
  const body = validate(updateCategorySchema, req.body);
  const category = await categoryService.updateCategory(id, body);

  res.json({
    success: true,
    message: "Category updated successfully",
    data: category,
  });
});

export const deleteCategory = asyncHandler(async (req, res) => {
  const id = parseCategoryId(req.params);
  const result = await categoryService.deleteCategory(id);

  res.json({
    success: true,
    message:
      result.action === "deactivated"
        ? "Category is referenced by collection requests and was deactivated instead of deleted"
        : "Category deleted successfully",
    data: result,
  });
});

export const setCategoryStatus = asyncHandler(async (req, res) => {
  const id = parseCategoryId(req.params);
  const { isActive } = validate(categoryStatusSchema, req.body);
  const category = await categoryService.setCategoryStatus(id, isActive);

  res.json({
    success: true,
    message: isActive
      ? "Category activated successfully"
      : "Category deactivated successfully",
    data: category,
  });
});

export const activateCategory = asyncHandler(async (req, res) => {
  const id = parseCategoryId(req.params);
  const category = await categoryService.setCategoryStatus(id, true);

  res.json({
    success: true,
    message: "Category activated successfully",
    data: category,
  });
});

export const deactivateCategory = asyncHandler(async (req, res) => {
  const id = parseCategoryId(req.params);
  const category = await categoryService.setCategoryStatus(id, false);

  res.json({
    success: true,
    message: "Category deactivated successfully",
    data: category,
  });
});
