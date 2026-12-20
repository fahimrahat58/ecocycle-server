import { Router } from "express";
import { authenticate } from "../../middlewares/auth.middleware.js";
import { authorize } from "../../middlewares/role.middleware.js";
import * as customerProfileController from "./customerProfile.controller.js";

const customerProfileRouter = Router();
customerProfileRouter.use(authenticate, authorize("CUSTOMER"));
customerProfileRouter.get("/", customerProfileController.getProfile);
customerProfileRouter.patch("/", customerProfileController.updateProfile);

const customerPaymentsRouter = Router();
customerPaymentsRouter.use(authenticate, authorize("CUSTOMER"));
customerPaymentsRouter.get("/", customerProfileController.listPayments);

const recyclingResultsRouter = Router();
recyclingResultsRouter.use(authenticate, authorize("CUSTOMER"));
recyclingResultsRouter.get("/", customerProfileController.listRecyclingResults);

export {
  customerPaymentsRouter,
  customerProfileRouter,
  recyclingResultsRouter,
};
