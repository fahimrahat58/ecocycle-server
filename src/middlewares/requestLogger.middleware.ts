import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import morgan from "morgan";

const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;
const HEX_ID_SEGMENT = /^[a-f0-9]{24}$/i;
const UUID_SEGMENT =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isProductionLogging = (
  env: NodeJS.ProcessEnv = process.env,
): boolean => env.NODE_ENV === "production" || Boolean(env.VERCEL);

const sanitizePathSegments = (path: string): string => {
  const safe = path
    .split("/")
    .map((segment) => {
      if (!segment) return "";
      if (HEX_ID_SEGMENT.test(segment) || UUID_SEGMENT.test(segment)) {
        return ":id";
      }
      if (
        segment.includes("@") ||
        /^ey[A-Za-z0-9_-]+\./.test(segment) ||
        segment.length > 48 ||
        !/^[A-Za-z0-9._~:-]+$/.test(segment)
      ) {
        return ":redacted";
      }
      return segment;
    })
    .join("/");

  return safe.startsWith("/") ? safe : `/${safe}`;
};

/** Return the matched route pattern, or a strictly sanitized static path. */
export const sanitizeRequestPath = (req: Request): string => {
  const base = typeof req.baseUrl === "string" ? req.baseUrl : "";

  if (typeof req.route?.path === "string" && req.route.path.length > 0) {
    return sanitizePathSegments(`${base}${req.route.path}`);
  }

  return sanitizePathSegments(req.path || "/");
};

const getRequestId = (req: Request, res: Response): string => {
  const incoming = req.get("x-request-id")?.trim();
  const requestId =
    incoming && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
  res.setHeader("X-Request-Id", requestId);
  return requestId;
};

// Override morgan's :url token so even development logs omit query strings
// (which may carry auth codes, reset tokens, or personal data).
morgan.token("url", (req) => sanitizeRequestPath(req as Request));

export interface LogSink {
  log: (line: string) => void;
  error: (line: string) => void;
}

const defaultLogSink: LogSink = {
  log: (line) => console.log(line),
  error: (line) => console.error(line),
};

export const createRequestLogger =
  (env: NodeJS.ProcessEnv = process.env, sink: LogSink = defaultLogSink) =>
  (req: Request, res: Response, next: NextFunction): void => {
    const requestId = getRequestId(req, res);

    if (!isProductionLogging(env)) {
      morgan("dev", {
        stream: {
          write: (line) =>
            sink.log(line.replace(/\x1b\[[0-9;]*m/g, "").trimEnd()),
        },
      })(req, res, next);
      return;
    }

    const start = process.hrtime.bigint();

    res.on("finish", () => {
      const durationMs =
        Math.round((Number(process.hrtime.bigint() - start) / 1e6) * 100) / 100;
      const entry = {
        timestamp: new Date().toISOString(),
        level: res.statusCode >= 500 ? "error" : "info",
        method: req.method,
        path: sanitizeRequestPath(req),
        status: res.statusCode,
        durationMs,
        requestId,
      };
      const line = JSON.stringify(entry);

      // Never suppress 5xx diagnostics: emit them on stderr for error monitoring.
      if (res.statusCode >= 500) {
        sink.error(line);
      } else {
        sink.log(line);
      }
    });

    next();
  };
