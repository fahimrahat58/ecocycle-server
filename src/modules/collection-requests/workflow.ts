import type { CollectionStatus, RequestPaymentStatus } from "../../models/index.js";
import { ApiError } from "../../utils/api-error.js";

/**
 * Authoritative EcoCycle collection request workflow:
 *
 * REQUESTED -> APPROVED -> SCHEDULED -> COLLECTED -> AWAITING_PAYMENT -> PAID -> COMPLETED
 * REQUESTED -> REJECTED
 * REQUESTED -> CANCELLED
 * APPROVED  -> CANCELLED
 *
 * Legacy statuses (PENDING / ASSIGNED / IN_PROGRESS) remain in the database enum
 * so historical documents are readable, but new workflow code never writes them.
 * PENDING is treated as the legacy alias of REQUESTED for review/cancel only.
 */
export const REQUEST_TRANSITIONS: Record<CollectionStatus, readonly CollectionStatus[]> = {
  PENDING: ["APPROVED", "REJECTED", "CANCELLED"],
  REQUESTED: ["APPROVED", "REJECTED", "CANCELLED"],
  APPROVED: ["SCHEDULED", "CANCELLED"],
  REJECTED: [],
  SCHEDULED: ["COLLECTED"],
  IN_PROGRESS: [],
  COLLECTED: ["AWAITING_PAYMENT"],
  AWAITING_PAYMENT: ["PAID"],
  PAID: ["COMPLETED"],
  COMPLETED: [],
  CANCELLED: [],
  ASSIGNED: [],
};

export const REVIEWABLE_STATUSES: readonly CollectionStatus[] = ["REQUESTED", "PENDING"];
export const CANCELLABLE_STATUSES: readonly CollectionStatus[] = ["REQUESTED", "APPROVED", "PENDING"];

const NEXT_STEP_HINTS: Record<CollectionStatus, string> = {
  PENDING: "await admin review (approve or reject)",
  REQUESTED: "await admin review (approve or reject)",
  APPROVED: "the assigned operator confirms the pickup schedule",
  REJECTED: "none (rejected)",
  ASSIGNED: "none (legacy status)",
  SCHEDULED: "the assigned operator collects the waste after the scheduled time",
  IN_PROGRESS: "none (legacy status)",
  COLLECTED: "the backend calculates the final fee",
  AWAITING_PAYMENT: "the customer completes payment through Stripe",
  PAID: "the assigned operator records recycling for every category and completes the request",
  COMPLETED: "none (completed)",
  CANCELLED: "none (cancelled)",
};

export const nextRequiredStep = (status: CollectionStatus): string => NEXT_STEP_HINTS[status] ?? "none";

export const canTransitionRequest = (
  current: CollectionStatus,
  target: CollectionStatus,
): boolean => (REQUEST_TRANSITIONS[current] ?? []).includes(target);

export const assertRequestTransition = (
  current: CollectionStatus,
  target: CollectionStatus,
  actionLabel: string,
): void => {
  if (current === target) {
    throw new ApiError(409, `Request is already ${current}. Next required step: ${nextRequiredStep(current)}.`);
  }
  if (!canTransitionRequest(current, target)) {
    throw new ApiError(
      409,
      `Cannot ${actionLabel} while the request is ${current}. Next required step: ${nextRequiredStep(current)}.`,
    );
  }
};

export const assertRequestInStatus = (
  current: CollectionStatus,
  expected: CollectionStatus,
  actionLabel: string,
): void => {
  if (current !== expected) {
    throw new ApiError(
      409,
      `Cannot ${actionLabel} while the request is ${current}. Next required step: ${nextRequiredStep(current)}.`,
    );
  }
};

export const assertPaymentStatusForStage = (
  requestStatus: CollectionStatus,
  paymentStatus: RequestPaymentStatus,
): void => {
  if (["REQUESTED", "PENDING", "APPROVED", "REJECTED", "SCHEDULED", "COLLECTED"].includes(requestStatus)) {
    if (paymentStatus !== "UNPAID") {
      throw new ApiError(409, `Payment status must remain UNPAID while the request is ${requestStatus}.`);
    }
    return;
  }
  if (requestStatus === "AWAITING_PAYMENT") {
    if (!["UNPAID", "PENDING", "FAILED", "CANCELLED"].includes(paymentStatus)) {
      throw new ApiError(409, `Request is AWAITING_PAYMENT and cannot have payment status ${paymentStatus}.`);
    }
    return;
  }
  if (requestStatus === "PAID" || requestStatus === "COMPLETED") {
    if (paymentStatus !== "PAID") {
      throw new ApiError(409, `Request is ${requestStatus} but payment is not verified as PAID.`);
    }
  }
};
