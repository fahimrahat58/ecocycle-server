import { Router } from "express";
import { authenticate } from "../../middlewares/auth.middleware.js";
import { authorize } from "../../middlewares/role.middleware.js";
import * as recyclingCenterController from "./recyclingCenter.controller.js";

const adminRecyclingCenterRouter = Router();
adminRecyclingCenterRouter.use(authenticate, authorize("ADMIN"));
adminRecyclingCenterRouter.get("/", recyclingCenterController.listRecyclingCenters);
adminRecyclingCenterRouter.post("/", recyclingCenterController.createRecyclingCenter);
adminRecyclingCenterRouter.get("/:id", recyclingCenterController.getRecyclingCenterById);
adminRecyclingCenterRouter.patch("/:id", recyclingCenterController.updateRecyclingCenter);
adminRecyclingCenterRouter.patch("/:id/status", recyclingCenterController.setRecyclingCenterStatus);
adminRecyclingCenterRouter.delete("/:id", recyclingCenterController.deleteRecyclingCenter);

// Active centers are safe to expose so operators/admins can populate optional
// selection controls. Only active records are returned.
const publicRecyclingCenterRouter = Router();
publicRecyclingCenterRouter.get("/active", recyclingCenterController.listActiveRecyclingCenters);

export { adminRecyclingCenterRouter, publicRecyclingCenterRouter };
