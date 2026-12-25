import type { Request, Response, NextFunction } from "express";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { USER_ROLES, User, type UserRole } from "../models/user.model.js";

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

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

interface AuthoritativeUser {
  id: string;
  role: UserRole;
  isActive: boolean;
}

/**
 * Re-validate the token's subject against the database on every request so
 * that deleted accounts, deactivated accounts and revoked privileges (role
 * changes) take effect immediately instead of waiting for the JWT to expire.
 * Returns null when the user no longer exists. Database failures are thrown
 * so the caller can fail closed (503) instead of allowing the request.
 */
const loadAuthoritativeUser = async (userId: string): Promise<AuthoritativeUser | null> => {
  if (!OBJECT_ID_PATTERN.test(userId)) return null;

  const user = await User.findById(userId)
    .select("role isActive")
    .lean<{ _id: unknown; role?: unknown; isActive?: unknown } | null>();

  if (!user) return null;

  const role = typeof user.role === "string" && (USER_ROLES as readonly string[]).includes(user.role)
    ? (user.role as UserRole)
    : "CUSTOMER";

  return {
    id: String(user._id),
    role,
    // Missing isActive is treated as active (pre-Phase-7.4 users); only an
    // explicit false marks the account as suspended/deactivated.
    isActive: user.isActive !== false,
  };
};

const sendAuthFailure = (
  res: Response,
  status: number,
  code: string,
  message: string,
): void => {
  res.status(status).json({ success: false, code, message });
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

    let authoritativeUser: AuthoritativeUser | null;
    try {
      authoritativeUser = await loadAuthoritativeUser(payload.sub);
    } catch {
      // Database outage must fail closed: never treat an unverifiable user
      // as authenticated, and never surface this as a 401 (which would make
      // the client throw away a still-valid session).
      sendAuthFailure(
        res,
        503,
        "AUTH_UNAVAILABLE",
        "Authentication service temporarily unavailable",
      );
      return;
    }

    if (!authoritativeUser) {
      sendAuthFailure(res, 401, "TOKEN_INVALID", "Invalid or expired token");
      return;
    }

    if (!authoritativeUser.isActive) {
      sendAuthFailure(res, 403, "ACCOUNT_DISABLED", "Account is inactive");
      return;
    }

    // The current database role is authoritative. A stale token that still
    // claims a revoked privilege keeps the claim in `tokenRole` but cannot
    // pass `authorize(...)`, which reads `req.user.role`.
    req.user = {
      id: authoritativeUser.id,
      email: payload.email,
      role: authoritativeUser.role,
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
