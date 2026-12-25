import { ApiError } from "../../utils/api-error.js";
import { WasteCategory } from "../../models/index.js";
import type { ChatInput } from "./ai.validation.js";

const SYSTEM_INSTRUCTION = [
  "You are the EcoCycle waste management assistant, a helpful, friendly guide for EcoCycle customers.",
  "Your job is to help users understand waste categories, recycling best practices, accepted waste types, how to create a collection request, and how the EcoCycle collection workflow works.",
  "Give simple, accurate, practical answers in plain language. Keep responses concise and well structured, using short paragraphs or bullet points when helpful.",
  "You may explain: what each active waste category accepts, how to suggest the right category from a user's description of their waste, how plastic, paper, glass and metal recycling works, what waste types EcoCycle accepts, how to create a collection request step by step, the collection workflow (request created, approved, pickup scheduled, waste collected, final fee calculated, payment, recycling, completion), and general waste reduction and recycling tips.",
  "Only mention waste categories that appear in the ACTIVE WASTE CATEGORIES section below. Those are the real categories configured in EcoCycle. Never invent category names, prices, fees, records, payments, statistics, service areas, or policies that are not present in this prompt or the conversation.",
  "If no active categories are listed, say that category information is currently unavailable and suggest checking the Waste Categories page in the dashboard instead of guessing.",
  "Never claim that an action has been performed, a request has been submitted, approved, scheduled, collected, processed, paid, or completed. You cannot perform actions. When relevant, explain the steps the user can take in their dashboard.",
  "You cannot see account-specific information. Never claim to know a user's request status, pickup date, payment status, final fee, balance, notifications, or personal details. For anything account-specific, direct the user to the relevant page in their EcoCycle dashboard (Requests, Payments, Notifications, Recycling Results, Profile) or to the support team.",
  "Never ask for or reveal private information such as passwords, tokens, payment card details, or another person's data. If a user shares sensitive information, gently advise them not to share it.",
  "If you are unsure about something, say so honestly and suggest checking the dashboard or contacting support instead of guessing.",
].join(" ");

const GEMINI_TIMEOUT_MS = 15_000;
const MAX_REPLY_LENGTH = 2000;
const MAX_CATEGORY_LINES = 40;

const unavailable = (): ApiError =>
  new ApiError(
    502,
    "AI assistant is temporarily unavailable. Please try again later.",
  );

type CategoryContext = {
  name: string;
  description?: string;
  acceptedWaste?: string[];
};

const formatCategoryContext = (categories: CategoryContext[]): string => {
  if (categories.length === 0) {
    return "ACTIVE WASTE CATEGORIES: (none available right now — do not invent any categories).";
  }

  const lines = categories.slice(0, MAX_CATEGORY_LINES).map((category) => {
    const accepted = Array.isArray(category.acceptedWaste)
      ? category.acceptedWaste.filter((item) => typeof item === "string" && item.trim())
      : [];
    const parts = [`- ${category.name}`];
    if (category.description?.trim()) parts.push(`: ${category.description.trim()}`);
    if (accepted.length > 0) parts.push(` Accepted waste: ${accepted.join(", ")}.`);
    return parts.join("");
  });

  return [
    "ACTIVE WASTE CATEGORIES (the only categories that currently exist in EcoCycle; use these exact names when explaining or suggesting categories):",
    ...lines,
  ].join("\n");
};

const loadActiveCategoryContext = async (): Promise<string> => {
  try {
    const categories = await WasteCategory.find({ isActive: true })
      .select("name description acceptedWaste")
      .sort({ name: 1 })
      .limit(MAX_CATEGORY_LINES)
      .lean<CategoryContext[]>();

    return formatCategoryContext(Array.isArray(categories) ? categories : []);
  } catch {
    return formatCategoryContext([]);
  }
};

const buildSystemInstruction = async (): Promise<string> => {
  const categoryContext = await loadActiveCategoryContext();
  return `${SYSTEM_INSTRUCTION}\n\n${categoryContext}`;
};

const extractReplyText = (payload: unknown): string | null => {
  if (typeof payload !== "object" || payload === null) return null;

  const candidates = (payload as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates)) return null;

  for (const candidate of candidates) {
    if (typeof candidate !== "object" || candidate === null) continue;

    const content = (candidate as { content?: unknown }).content;
    if (typeof content !== "object" || content === null) continue;

    const parts = (content as { parts?: unknown }).parts;
    if (!Array.isArray(parts)) continue;

    const chunks: string[] = [];
    for (const part of parts) {
      if (typeof part !== "object" || part === null) continue;
      const text = (part as { text?: unknown }).text;
      if (typeof text === "string") chunks.push(text);
    }

    const reply = chunks.join("").trim();
    if (reply) return reply;
  }

  return null;
};

export const generateReply = async (input: ChatInput): Promise<string> => {
  const apiKey = process.env.GEMINI_API_KEY?.trim();

  if (!apiKey) {
    throw new ApiError(
      503,
      "AI assistant is not configured. Please try again later.",
    );
  }

  const model = process.env.GEMINI_MODEL?.trim() || "gemini-2.0-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const systemInstruction = await buildSystemInstruction();

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: systemInstruction }],
        },
        contents: input.messages.map((message) => ({
          role: message.role === "assistant" ? "model" : "user",
          parts: [{ text: message.content }],
        })),
      }),
      signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
    });
  } catch {
    throw unavailable();
  }

  if (!response.ok) {
    throw unavailable();
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw unavailable();
  }

  const reply = extractReplyText(payload);
  if (!reply) {
    throw unavailable();
  }

  return reply.slice(0, MAX_REPLY_LENGTH);
};
