import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import connectDatabase from "./config/database.js";
import { errorHandler } from "./middlewares/error.middleware.js";
import { stripeWebhookRouter } from "./modules/payments/payment.routes.js";
import apiRouter from "./routes/index.js";

const app = express();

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
      "http://localhost:3000",
      "http://localhost:3001",
      "http://127.0.0.1:3000",
      "http://127.0.0.1:3001",
    ]
      .map(normalizeOrigin)
      .filter((origin): origin is string => Boolean(origin)),
  ),
);

const isAllowedOrigin = (origin: string): boolean => {
  if (allowedOrigins.includes(origin)) return true;

  try {
    const url = new URL(origin);

    return url.protocol === "https:" && url.hostname.endsWith(".vercel.app");
  } catch {
    return false;
  }
};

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
app.use(morgan("dev"));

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
