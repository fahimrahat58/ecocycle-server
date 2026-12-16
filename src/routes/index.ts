import { Router } from "express";
import { authenticate } from "../middlewares/auth.middleware.js";
import { authorize } from "../middlewares/role.middleware.js";
import {
  adminCategoryRouter,
  publicCategoryRouter,
} from "../modules/categories/category.routes.js";
import { customerCollectionRequestRouter } from "../modules/collection-requests/collectionRequest.routes.js";
import {
  adminCollectionRequestRouter,
  adminOperatorRouter,
  operatorCollectionRequestRouter,
} from "../modules/operator-workflow/operatorWorkflow.routes.js";
import {
  adminPaymentRouter,
  customerPaymentRouter,
} from "../modules/payments/payment.routes.js";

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
router.use("/customer/collection-requests", customerCollectionRequestRouter);
router.use("/admin/operators", adminOperatorRouter);
router.use("/admin/collection-requests", adminCollectionRequestRouter);
router.use("/admin/collection-requests", adminPaymentRouter);
router.use("/customer/collection-requests", customerPaymentRouter);
router.use("/operator/collection-requests", operatorCollectionRequestRouter);

export default router;
