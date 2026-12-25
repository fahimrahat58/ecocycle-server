import { Router } from "express";
import { authenticate } from "../../middlewares/auth.middleware.js";
import { authorize } from "../../middlewares/role.middleware.js";
import * as customerProfileController from "./customerProfile.controller.js";

const customerProfileRouter = Router();
customerProfileRouter.use(authenticate, authorize("CUSTOMER"));
customerProfileRouter.get("/", customerProfileController.getProfile);
customerProfileRouter.patch("/", customerProfileController.updateProfile);

const adminProfileRouter = Router();
adminProfileRouter.use(authenticate, authorize("ADMIN"));
adminProfileRouter.get("/", customerProfileController.getAdminProfile);
adminProfileRouter.patch("/", customerProfileController.updateAdminProfile);

const operatorProfileRouter = Router();
operatorProfileRouter.use(authenticate, authorize("OPERATOR"));
operatorProfileRouter.get("/", customerProfileController.getOperatorProfile);
operatorProfileRouter.patch("/", customerProfileController.updateOperatorProfile);

const customerPaymentsRouter = Router();
customerPaymentsRouter.use(authenticate, authorize("CUSTOMER"));
customerPaymentsRouter.get("/", customerProfileController.listPayments);

const recyclingResultsRouter = Router();
recyclingResultsRouter.use(authenticate, authorize("CUSTOMER"));
recyclingResultsRouter.get("/", customerProfileController.listRecyclingResults);

export {
  adminProfileRouter,
  customerPaymentsRouter,
  customerProfileRouter,
  operatorProfileRouter,
  recyclingResultsRouter,
};
