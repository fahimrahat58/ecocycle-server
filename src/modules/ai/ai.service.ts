import { ApiError } from "../../utils/api-error.js";
import type { ChatInput } from "./ai.validation.js";

const SYSTEM_INSTRUCTION = [
  "You are the EcoCycle support assistant.",
  "Answer only from the context supplied by the user and from general recycling guidance.",
  "Never claim account-specific status, prices, pickup details, or payment facts.",
  "Never execute actions or promise that an action has been performed.",
  "For account-specific details, recommend the official EcoCycle dashboard or the support team.",
].join(" ");

const GEMINI_TIMEOUT_MS = 15_000;
const MAX_REPLY_LENGTH = 2000;

const unavailable = (): ApiError =>
  new ApiError(
    502,
    "AI assistant is temporarily unavailable. Please try again later.",
  );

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
          parts: [{ text: SYSTEM_INSTRUCTION }],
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
