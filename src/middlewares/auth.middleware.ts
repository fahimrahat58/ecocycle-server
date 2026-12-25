import type { Request, Response, NextFunction } from "express";
import { createRemoteJWKSet, jwtVerify } from "jose";

export interface AuthUser {
  id: string;
  email: string;
  role: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

const rawAuthUrl = process.env.BETTER_AUTH_URL?.trim();

if (!rawAuthUrl) {
  throw new Error("BETTER_AUTH_URL is missing");
}

// Normalize the same way the Better Auth server config does so issuer,
// audience and the JWKS URL always match even if the env value has a
// trailing slash.
const authUrl = rawAuthUrl.replace(/\/+$/, "");

const JWKS = createRemoteJWKSet(new URL("/api/auth/jwks", authUrl));

type JoseErrorLike = { code?: unknown };

const getErrorCode = (error: unknown): string => {
  if (!error || typeof error !== "object") return "";
  const candidate = error as JoseErrorLike;
  return typeof candidate.code === "string" ? candidate.code : "";
};

/**
 * A failure to reach or read the JWKS endpoint is an infrastructure problem,
 * not proof that the caller's token is invalid. Returning 503 instead of 401
 * prevents clients from treating a transient auth-service outage as a
 * revoked session.
 */
const isJwksUnavailable = (error: unknown, code: string): boolean => {
  if (code === "ERR_JWKS_TIMEOUT" || code === "ERR_JOSE_GENERIC" || code === "ERR_JWKS_INVALID") {
    return true;
  }
  // fetch() network failures surface as TypeError (no jose error code).
  return error instanceof TypeError;
};

export const authenticate = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const authorization = req.headers.authorization;

  if (!authorization?.startsWith("Bearer ")) {
    res.status(401).json({
      success: false,
      code: "AUTH_REQUIRED",
      message: "Authentication required",
    });
    return;
  }

  const token = authorization.slice(7).trim();

  if (!token) {
    res.status(401).json({
      success: false,
      code: "AUTH_REQUIRED",
      message: "Authentication required",
    });
    return;
  }

  try {
    const { payload } = await jwtVerify(token, JWKS, {
      issuer: authUrl,
      audience: authUrl,
      algorithms: ["EdDSA"],
    });

    if (
      typeof payload.sub !== "string" ||
      typeof payload.email !== "string" ||
      typeof payload.role !== "string"
    ) {
      res.status(401).json({
        success: false,
        code: "TOKEN_INVALID",
        message: "Invalid authentication token",
      });
      return;
    }

    req.user = {
      id: payload.sub,
      email: payload.email,
      role: payload.role,
    };

    next();
  } catch (error) {
    const code = getErrorCode(error);

    if (isJwksUnavailable(error, code)) {
      res.status(503).json({
        success: false,
        code: "AUTH_UNAVAILABLE",
        message: "Authentication service temporarily unavailable",
      });
      return;
    }

    res.status(401).json({
      success: false,
      code: code === "ERR_JWT_EXPIRED" ? "TOKEN_EXPIRED" : "TOKEN_INVALID",
      message: "Invalid or expired token",
    });
  }
};
