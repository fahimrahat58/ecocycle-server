import { z } from "zod";

export const chatMessageSchema = z
  .object({
    role: z.enum(["user", "assistant"]),
    content: z.string().trim().min(1).max(4000),
  })
  .strict();

export const chatRequestSchema = z
  .object({
    messages: z.array(chatMessageSchema).min(1).max(12),
  })
  .strict()
  .refine(
    (value) =>
      value.messages.reduce((total, message) => total + message.content.length, 0) <=
      12000,
    {
      message: "Total message content cannot exceed 12000 characters",
      path: ["messages"],
    },
  );

export type ChatInput = z.infer<typeof chatRequestSchema>;
