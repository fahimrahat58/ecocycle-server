import express from "express";
import cors from "cors";
import helmet from "helmet";
import connectDatabase from "./config/database.js";
import { errorHandler } from "./middlewares/error.middleware.js";
import { createRequestLogger } from "./middlewares/requestLogger.middleware.js";
import { stripeWebhookRouter } from "./modules/payments/payment.routes.js";
import apiRouter from "./routes/index.js";

const app = express();

// Behind Vercel's single reverse proxy, req.ip uses the rightmost proxy-set
// X-Forwarded-For entry rather than a client-spoofed value.
app.set("trust proxy", 1);

app.use(helmet());

const normalizeOrigin = (value: string | undefined): string | null => {
  const trimmed = value?.trim();

  if (!trimmed) return null;

  try {
    const url = new URL(trimmed);

    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      /[*?]/.test(url.hostname)
    ) {
      return null;
    }

    return url.origin;
  } catch {
    return null;
  }
};

const LOCALHOST_ORIGINS = [
  "http://localhost:3000",
  "http://localhost:3001",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:3001",
] as const;

const isProductionDeployment = Boolean(
  process.env.VERCEL?.trim() || process.env.VERCEL_ENV?.trim(),
);

const isLocalhostOrigin = (origin: string): boolean => {
  try {
    const hostname = new URL(origin).hostname;
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1";
  } catch {
    return false;
  }
};

const configuredOrigins = [
  process.env.CLIENT_URL,
  process.env.BETTER_AUTH_URL,
  // Explicit production frontend origin (avoids a wildcard *.vercel.app
  // bypass where any attacker-owned Vercel deployment could be reflected).
  "https://ecocycle-client-jet.vercel.app",
]
  .map(normalizeOrigin)
  .filter((origin): origin is string => Boolean(origin));

// Development keeps the fixed localhost list; production never trusts
// localhost origins, even if one leaks into the environment configuration.
const allowedOrigins = Array.from(
  new Set(
    isProductionDeployment
      ? configuredOrigins.filter((origin) => !isLocalhostOrigin(origin))
      : [...configuredOrigins, ...LOCALHOST_ORIGINS],
  ),
);

const isAllowedOrigin = (origin: string): boolean =>
  allowedOrigins.includes(origin);

const corsOptions: cors.CorsOptions = {
  origin(origin, callback) {
    // Allow server-to-server requests without an Origin header.
    if (!origin) {
      callback(null, true);
      return;
    }

    if (isAllowedOrigin(origin)) {
      callback(null, true);
      return;
    }

    callback(null, false);
  },
  credentials: true,
  methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
  optionsSuccessStatus: 204,
};

app.use(cors(corsOptions));

// Prevent shared/browser caching of authenticated or private API responses
// (F-09: platform default sent `Cache-Control: public, max-age=0, ...`).
const PRIVATE_API_PREFIXES = [
  "/api/me",
  "/api/admin",
  "/api/customer",
  "/api/operator",
  "/api/uploads",
  "/api/notifications",
  "/api/ai",
];

app.use((req, res, next) => {
  if (
    req.headers.authorization ||
    PRIVATE_API_PREFIXES.some((prefix) => req.path === prefix || req.path.startsWith(`${prefix}/`))
  ) {
    res.setHeader("Cache-Control", "private, no-store");
  }
  next();
});

// Ensure MongoDB is connected before handling any route,
// including Stripe webhooks.
app.use(async (_req, _res, next) => {
  try {
    await connectDatabase();
    next();
  } catch (error) {
    next(error);
  }
});

// Stripe webhook must stay before express.json()
// to preserve the original request body for signature verification.
app.use("/api/webhooks/stripe", stripeWebhookRouter);

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(createRequestLogger());

app.use("/api", apiRouter);

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "Route not found",
  });
});

app.use(errorHandler);

export default app;
