import { z } from "zod";

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
const positiveInteger = (max: number) =>
  z.preprocess((value) => {
    if (typeof value !== "string" || !/^\d+$/.test(value)) return value;
    return Number(value);
  }, z.number().int().min(1).max(max));

export const listNotificationsQuerySchema = z.object({
  page: positiveInteger(100000).default(1),
  limit: positiveInteger(100).default(20),
  unreadOnly: z.enum(["true", "false"]).optional(),
}).strict();

export const notificationIdParamSchema = z.object({
  id: z.string().regex(OBJECT_ID_PATTERN, "Notification id must be a valid MongoDB ObjectId"),
}).strict();

export type ListNotificationsQuery = z.infer<typeof listNotificationsQuerySchema>;
