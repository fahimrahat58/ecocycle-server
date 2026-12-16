import express, { Router } from "express";
import { authenticate } from "../../middlewares/auth.middleware.js";
import { authorize } from "../../middlewares/role.middleware.js";
import * as paymentController from "./payment.controller.js";

const adminPaymentRouter = Router();

adminPaymentRouter.use(authenticate, authorize("ADMIN"));
adminPaymentRouter.patch(
  "/:id/final-amount",
  paymentController.setFinalAmount,
);

const customerPaymentRouter = Router();

customerPaymentRouter.use(authenticate, authorize("CUSTOMER"));
customerPaymentRouter.post("/:id/pay", paymentController.createCheckoutSession);

const stripeWebhookRouter = Router();

// express.raw must see the untouched bytes before express.json() runs.
stripeWebhookRouter.post(
  "/",
  express.raw({ type: "application/json" }),
  paymentController.handleStripeWebhook,
);

export {
  adminPaymentRouter,
  customerPaymentRouter,
  stripeWebhookRouter,
};
