import express, { Router } from "express";
import { authenticate } from "../../middlewares/auth.middleware.js";
import { createRateLimiter } from "../../middlewares/rateLimit.middleware.js";
import { authorize } from "../../middlewares/role.middleware.js";
import * as paymentController from "./payment.controller.js";

const adminPaymentRouter = Router();

adminPaymentRouter.use(authenticate, authorize("ADMIN"));
adminPaymentRouter.patch(
  "/:id/final-amount",
  paymentController.setFinalAmount,
);

const adminPaymentsReadRouter = Router();
adminPaymentsReadRouter.use(authenticate, authorize("ADMIN"));
adminPaymentsReadRouter.get("/", paymentController.listPaymentsForAdmin);
adminPaymentsReadRouter.get("/:id", paymentController.getPaymentByIdForAdmin);

const customerPaymentRouter = Router();

customerPaymentRouter.use(
  authenticate,
  authorize("CUSTOMER"),
  createRateLimiter({
    scope: "checkout",
    windowMs: 15 * 60_000,
    max: 10,
    methods: ["POST"],
  }),
);
customerPaymentRouter.post("/:id/pay", paymentController.createCheckoutSession);
customerPaymentRouter.post(
  "/:id/confirm-payment",
  paymentController.confirmCheckoutSession,
);

const stripeWebhookRouter = Router();

// express.raw must see the untouched bytes before express.json() runs.
stripeWebhookRouter.post(
  "/",
  express.raw({ type: "application/json" }),
  paymentController.handleStripeWebhook,
);

export {
  adminPaymentRouter,
  adminPaymentsReadRouter,
  customerPaymentRouter,
  stripeWebhookRouter,
};
