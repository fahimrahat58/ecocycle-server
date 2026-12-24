import type { NextFunction, Request, Response } from "express";

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

interface RateLimitStore {
  entries: Map<string, RateLimitEntry>;
  lastPrunedAt: number;
}

interface RateLimiterOptions {
  scope: string;
  windowMs: number;
  max: number;
  methods?: readonly string[];
}

// Cached on globalThis so warm serverless isolates and module reloads share
// the same bucket table. This is a best-effort per-instance limiter; strict
// multi-instance enforcement requires a shared store (e.g. Redis/Upstash).
const globalStore = globalThis as typeof globalThis & {
  __ecocycleRateLimitStore?: RateLimitStore;
};

const getStore = (): RateLimitStore => {
  if (!globalStore.__ecocycleRateLimitStore) {
    globalStore.__ecocycleRateLimitStore = {
      entries: new Map(),
      lastPrunedAt: Date.now(),
    };
  }
  return globalStore.__ecocycleRateLimitStore;
};

const pruneExpired = (store: RateLimitStore, now: number): void => {
  if (now - store.lastPrunedAt < 60_000) return;
  store.lastPrunedAt = now;
  for (const [key, entry] of store.entries) {
    if (entry.resetAt <= now) store.entries.delete(key);
  }
};

export const resetRateLimitStore = (): void => {
  getStore().entries.clear();
};

export const createRateLimiter = (options: RateLimiterOptions) => {
  const { scope, windowMs, max, methods } = options;
  const allowedMethods = methods ? new Set(methods) : null;

  return (req: Request, res: Response, next: NextFunction): void => {
    if (allowedMethods && !allowedMethods.has(req.method)) {
      next();
      return;
    }

    const now = Date.now();
    const store = getStore();
    pruneExpired(store, now);

    // Prefer authenticated identity so shared NAT IPs do not throttle
    // unrelated users; fall back to client IP for unauthenticated traffic.
    const identity = req.user?.id
      ? `user:${req.user.id}`
      : `ip:${req.ip ?? req.socket.remoteAddress ?? "unknown"}`;
    const key = `${scope}:${identity}`;

    let entry = store.entries.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      store.entries.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, max - entry.count);
    const resetSeconds = Math.ceil(entry.resetAt / 1000);

    res.setHeader("X-RateLimit-Limit", String(max));
    res.setHeader("X-RateLimit-Remaining", String(remaining));
    res.setHeader("X-RateLimit-Reset", String(resetSeconds));

    if (entry.count > max) {
      res.setHeader("Retry-After", String(Math.ceil((entry.resetAt - now) / 1000)));
      res.status(429).json({
        success: false,
        message: "Too many requests. Please try again later.",
      });
      return;
    }

    next();
  };
};
