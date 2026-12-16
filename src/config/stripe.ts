import Stripe from "stripe";

const getRequiredEnv = (name: string): string => {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`${name} is missing`);
  }

  return value;
};

const secretKey = getRequiredEnv("STRIPE_SECRET_KEY");

// Phase 6 intentionally supports Stripe test mode only. This prevents a
// production/live key from being used by the backend because of a bad deploy.
if (!secretKey.startsWith("sk_test_")) {
  throw new Error("STRIPE_SECRET_KEY must be a Stripe TEST MODE secret key");
}

const webhookSecret = getRequiredEnv("STRIPE_WEBHOOK_SECRET");
const configuredCurrency = getRequiredEnv("STRIPE_CURRENCY").toUpperCase();

if (!/^[A-Z]{3}$/.test(configuredCurrency)) {
  throw new Error("STRIPE_CURRENCY must be a 3-letter ISO currency code");
}

const configuredClientUrl = getRequiredEnv("CLIENT_URL");

try {
  const parsedClientUrl = new URL(configuredClientUrl);

  if (!["http:", "https:"].includes(parsedClientUrl.protocol)) {
    throw new Error("Invalid protocol");
  }
} catch {
  throw new Error("CLIENT_URL must be a valid http(s) URL");
}

export const stripe = new Stripe(secretKey);
export const stripeWebhookSecret = webhookSecret;
export const stripeCurrency = configuredCurrency;
export const clientUrl = configuredClientUrl;
