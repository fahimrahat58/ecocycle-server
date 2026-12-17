import type { Request } from "express";
import type { Types } from "mongoose";
import { ApiError } from "../../utils/api-error.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { toObjectId, validate } from "../../utils/validation.js";
import * as paymentService from "./payment.service.js";
import * as paymentAdminService from "./payment.admin.service.js";
import {
  collectionRequestPaymentIdParamSchema,
  listAdminPaymentsQuerySchema,
  paymentIdParamSchema,
  setFinalAmountSchema,
  startPaymentSchema,
} from "./payment.validation.js";

const getCustomerId = (req: Request): Types.ObjectId => {
  const customerId = req.user?.id;

  if (!customerId) {
    throw new ApiError(401, "Authentication required");
  }

  return toObjectId(customerId, "customer id");
};

const parseCollectionRequestId = (params: unknown): Types.ObjectId => {
  const { id } = validate(collectionRequestPaymentIdParamSchema, params);
  return toObjectId(id, "collection request id");
};

export const setFinalAmount = asyncHandler(async (req, res) => {
  const requestId = parseCollectionRequestId(req.params);
  const body = validate(setFinalAmountSchema, req.body);
  const request = await paymentService.setFinalAmount(requestId, body);

  res.json({
    success: true,
    message: "Final amount set successfully",
    data: request,
  });
});

export const createCheckoutSession = asyncHandler(async (req, res) => {
  validate(startPaymentSchema, req.body);
  const requestId = parseCollectionRequestId(req.params);
  const customerId = getCustomerId(req);
  const checkout = await paymentService.createCheckoutSession(
    customerId,
    requestId,
  );

  res.status(201).json({
    success: true,
    message: "Checkout session created successfully",
    data: checkout,
  });
});

export const handleStripeWebhook = asyncHandler(async (req, res) => {
  const signature = req.headers["stripe-signature"];

  if (typeof signature !== "string" || signature.trim() === "") {
    throw new ApiError(400, "Missing Stripe signature");
  }

  if (!Buffer.isBuffer(req.body)) {
    throw new ApiError(400, "Invalid Stripe webhook payload");
  }

  const event = paymentService.verifyStripeWebhookEvent(req.body, signature);
  const result = await paymentService.handleStripeEvent(event);

  res.json(result);
});

export const listPaymentsForAdmin = asyncHandler(async (req, res) => {
  const query = validate(listAdminPaymentsQuerySchema, req.query);
  const result = await paymentAdminService.listPaymentsForAdmin(query);

  res.json({
    success: true,
    message: "Payments retrieved successfully",
    data: {
      payments: result.payments,
      pagination: result.pagination,
    },
  });
});

export const getPaymentByIdForAdmin = asyncHandler(async (req, res) => {
  const { id } = validate(paymentIdParamSchema, req.params);
  const payment = await paymentAdminService.getPaymentByIdForAdmin(toObjectId(id, "payment id"));

  res.json({
    success: true,
    message: "Payment retrieved successfully",
    data: payment,
  });
});
