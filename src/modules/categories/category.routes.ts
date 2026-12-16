import { Router } from "express";
import { authenticate } from "../../middlewares/auth.middleware.js";
import { authorize } from "../../middlewares/role.middleware.js";
import * as categoryController from "./category.controller.js";

const adminCategoryRouter = Router();

adminCategoryRouter.use(authenticate, authorize("ADMIN"));

adminCategoryRouter.get("/", categoryController.listCategories);
adminCategoryRouter.post("/", categoryController.createCategory);
adminCategoryRouter.get("/:id", categoryController.getCategoryById);
adminCategoryRouter.patch("/:id", categoryController.updateCategory);
adminCategoryRouter.patch("/:id/status", categoryController.setCategoryStatus);
adminCategoryRouter.post("/:id/activate", categoryController.activateCategory);
adminCategoryRouter.post(
  "/:id/deactivate",
  categoryController.deactivateCategory,
);
adminCategoryRouter.delete("/:id", categoryController.deleteCategory);

const publicCategoryRouter = Router();

publicCategoryRouter.get("/active", categoryController.listActiveCategories);
publicCategoryRouter.get("/:id", categoryController.getPublicCategoryById);

export { adminCategoryRouter, publicCategoryRouter };
