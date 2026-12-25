import type { ErrorRequestHandler, Response } from "express";
import mongoose from "mongoose";
import { ZodError } from "zod";
import { ApiError } from "../utils/api-error.js";
import { redactLogValue } from "../utils/logRedaction.js";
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

type BodyParserError = SyntaxError & {
  type?: string;
  status?: number;
  statusCode?: number;
};

const isBodyParserError = (error: unknown): error is BodyParserError => {
  if (!(error instanceof SyntaxError)) return false;
  const candidate = error as BodyParserError;
  return (
    typeof candidate.type === "string" ||
    typeof candidate.status === "number" ||
    typeof candidate.statusCode === "number"
  );
};

export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof ApiError) {
    sendFailure(res, error.statusCode, error.message, error.details);
    return;
  }

  // body-parser body size limit errors are flagged `entity.too.large` (413)
  // with a PayloadTooLargeError (not a SyntaxError). Map them explicitly so
  // oversized requests receive 413 instead of falling through to a 500.
  const bodyParserCandidate = error as BodyParserError | null;
  if (
    bodyParserCandidate &&
    typeof bodyParserCandidate === "object" &&
    bodyParserCandidate.type === "entity.too.large"
  ) {
    sendFailure(res, 413, "Request body is too large");
    return;
  }

  // Malformed JSON bodies are rejected by express.json() with a SyntaxError
  // flagged as `entity.parse.failed` (status 400). They are a client error,
  // not a server fault, so they must not surface as HTTP 500.
  if (error instanceof SyntaxError && isBodyParserError(error)) {
    if (error.type === "entity.parse.failed") {
      sendFailure(res, 400, "Malformed JSON in request body");
      return;
    }

    // Any other body-parser SyntaxError (e.g. a future parser failure) is
    // still a client error and must never leak parser internals.
    sendFailure(res, 400, "Invalid request body");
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
  console.error("Unhandled API error:", redactLogValue(error, isProduction));

  sendFailure(res, 500, "Internal server error");
};
