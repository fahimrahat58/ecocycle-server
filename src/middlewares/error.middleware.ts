import type { ErrorRequestHandler, Response } from "express";
import mongoose from "mongoose";
import { ZodError } from "zod";
import { ApiError } from "../utils/api-error.js";
import { isDuplicateKeyError } from "../utils/mongo-error.js";

const sendFailure = (
  res: Response,
  statusCode: number,
  message: string,
  details?: unknown,
): void => {
  res.status(statusCode).json({
    success: false,
    message,
    ...(details === undefined ? {} : { details }),
  });
};

export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof ApiError) {
    sendFailure(res, error.statusCode, error.message, error.details);
    return;
  }

  if (error instanceof ZodError) {
    sendFailure(
      res,
      400,
      "Validation failed",
      error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    );
    return;
  }

  if (error instanceof mongoose.Error.ValidationError) {
    const firstMessage = Object.values(error.errors)[0]?.message;
    sendFailure(res, 400, firstMessage ?? "Validation failed");
    return;
  }

  if (error instanceof mongoose.Error.CastError) {
    sendFailure(res, 400, `Invalid ${error.path}`);
    return;
  }

  if (isDuplicateKeyError(error)) {
    sendFailure(res, 409, "A duplicate value violates a unique constraint");
    return;
  }

  const isProduction = process.env.NODE_ENV === "production";
  console.error(
    "Unhandled API error:",
    isProduction
      ? error instanceof Error
        ? error.message
        : "Unknown error"
      : error,
  );

  sendFailure(res, 500, "Internal server error");
};
