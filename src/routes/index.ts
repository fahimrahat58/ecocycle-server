import { Router } from "express";
import { authenticate } from "../middlewares/auth.middleware.js";
import { authorize } from "../middlewares/role.middleware.js";
import {
  adminCategoryRouter,
  publicCategoryRouter,
} from "../modules/categories/category.routes.js";
import {
  adminCollectionRequestReadRouter,
  customerCollectionRequestRouter,
} from "../modules/collection-requests/collectionRequest.routes.js";
import {
  adminCollectionRequestRouter,
  adminOperatorRouter,
  operatorCollectionRequestRouter,
} from "../modules/operator-workflow/operatorWorkflow.routes.js";
import {
  adminPaymentRouter,
  adminPaymentsReadRouter,
  customerPaymentRouter,
} from "../modules/payments/payment.routes.js";
import { adminDashboardRouter } from "../modules/admin/admin.routes.js";
import { adminCustomerRouter } from "../modules/admin/customers/adminCustomer.routes.js";
import { notificationRouter } from "../modules/notifications/notification.routes.js";
import {
  adminServiceAreaRouter,
  publicServiceAreaRouter,
} from "../modules/service-areas/serviceArea.routes.js";
import {
  adminRecyclingCenterRouter,
  publicRecyclingCenterRouter,
} from "../modules/recycling-centers/recyclingCenter.routes.js";
import { aiRouter } from "../modules/ai/ai.routes.js";
import {
  adminAnalyticsRouter,
  customerAnalyticsRouter,
  operatorAnalyticsRouter,
} from "../modules/analytics/analytics.routes.js";
import {
  adminProfileRouter,
  customerPaymentsRouter,
  customerProfileRouter,
  operatorProfileRouter,
  recyclingResultsRouter,
} from "../modules/customer-profile/customerProfile.routes.js";
import { uploadsRouter } from "../modules/uploads/uploads.routes.js";

const router = Router();

router.get("/health", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "EcoCycle API is running!",
  });
});

router.get("/me", authenticate, (req, res) => {
  res.json({
    success: true,
    user: req.user,
  });
});

router.get("/admin-check", authenticate, authorize("ADMIN"), (_req, res) => {
  res.json({
    success: true,
    message: "Admin access granted",
  });
});

router.get(
  "/operator-check",
  authenticate,
  authorize("OPERATOR", "ADMIN"),
  (_req, res) => {
    res.json({
      success: true,
      message: "Operator access granted",
    });
  },
);

router.use("/admin/categories", adminCategoryRouter);
router.use("/categories", publicCategoryRouter);
router.use("/admin/service-areas", adminServiceAreaRouter);
router.use("/service-areas", publicServiceAreaRouter);
router.use("/admin/recycling-centers", adminRecyclingCenterRouter);
router.use("/recycling-centers", publicRecyclingCenterRouter);
router.use("/customer/collection-requests", customerCollectionRequestRouter);
router.use("/admin/operators", adminOperatorRouter);
router.use("/admin/collection-requests", adminCollectionRequestReadRouter);
router.use("/admin/collection-requests", adminCollectionRequestRouter);
router.use("/admin/collection-requests", adminPaymentRouter);
router.use("/admin/payments", adminPaymentsReadRouter);
router.use("/admin/dashboard", adminDashboardRouter);
router.use("/admin/customers", adminCustomerRouter);
router.use("/customer/collection-requests", customerPaymentRouter);
router.use("/operator/collection-requests", operatorCollectionRequestRouter);
router.use("/notifications", notificationRouter);
router.use("/ai", aiRouter);
router.use("/admin/analytics", adminAnalyticsRouter);
router.use("/customer/analytics", customerAnalyticsRouter);
router.use("/operator/analytics", operatorAnalyticsRouter);
router.use("/customer/profile", customerProfileRouter);
router.use("/admin/profile", adminProfileRouter);
router.use("/operator/profile", operatorProfileRouter);
router.use("/customer/payments", customerPaymentsRouter);
router.use("/customer/recycling-results", recyclingResultsRouter);
router.use("/uploads", uploadsRouter);

export default router;
