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
    return new URL(trimmed).origin;
  } catch {
    return null;
  }
};

const allowedOrigins = Array.from(
  new Set(
    [
      process.env.CLIENT_URL,
      process.env.BETTER_AUTH_URL,
      // Explicit production frontend origin (avoids a wildcard *.vercel.app
      // bypass where any attacker-owned Vercel deployment could be reflected).
      "https://ecocycle-client-jet.vercel.app",
      "http://localhost:3000",
      "http://localhost:3001",
      "http://127.0.0.1:3000",
      "http://127.0.0.1:3001",
    ]
      .map(normalizeOrigin)
      .filter((origin): origin is string => Boolean(origin)),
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
    path: req.originalUrl,
  });
});

app.use(errorHandler);

export default app;
