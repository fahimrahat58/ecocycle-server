import { Router } from "express";
import { authenticate } from "../../middlewares/auth.middleware.js";
import { authorize } from "../../middlewares/role.middleware.js";
import * as analyticsController from "./analytics.controller.js";

const adminAnalyticsRouter = Router();
adminAnalyticsRouter.use(authenticate, authorize("ADMIN"));
adminAnalyticsRouter.get("/", analyticsController.getAdminAnalytics);

const customerAnalyticsRouter = Router();
customerAnalyticsRouter.use(authenticate, authorize("CUSTOMER"));
customerAnalyticsRouter.get("/", analyticsController.getCustomerAnalytics);

const operatorAnalyticsRouter = Router();
operatorAnalyticsRouter.use(authenticate, authorize("OPERATOR"));
operatorAnalyticsRouter.get("/", analyticsController.getOperatorAnalytics);

export {
  adminAnalyticsRouter,
  customerAnalyticsRouter,
  operatorAnalyticsRouter,
};
