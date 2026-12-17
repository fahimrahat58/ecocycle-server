import { Router } from "express";
import { authenticate } from "../../middlewares/auth.middleware.js";
import { authorize } from "../../middlewares/role.middleware.js";
import * as serviceAreaController from "./serviceArea.controller.js";

const adminServiceAreaRouter = Router();
adminServiceAreaRouter.use(authenticate, authorize("ADMIN"));
adminServiceAreaRouter.get("/", serviceAreaController.listServiceAreas);
adminServiceAreaRouter.post("/", serviceAreaController.createServiceArea);
adminServiceAreaRouter.get("/:id", serviceAreaController.getServiceAreaById);
adminServiceAreaRouter.patch("/:id", serviceAreaController.updateServiceArea);
adminServiceAreaRouter.patch("/:id/status", serviceAreaController.setServiceAreaStatus);
adminServiceAreaRouter.delete("/:id", serviceAreaController.deleteServiceArea);

const publicServiceAreaRouter = Router();
publicServiceAreaRouter.get("/active", serviceAreaController.listActiveServiceAreas);

export { adminServiceAreaRouter, publicServiceAreaRouter };
