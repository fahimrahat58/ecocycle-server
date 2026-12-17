import type { Types } from "mongoose";
import { Notification, type NotificationType } from "../../models/index.js";
import { isDuplicateKeyError } from "../../utils/mongo-error.js";

export interface EmitNotificationInput {
  userId: Types.ObjectId | string;
  title: string;
  message: string;
  type: NotificationType;
  relatedRequestId?: Types.ObjectId | string | null;
  dedupeKey?: string | null;
}

export const emitNotificationSafely = async (input: EmitNotificationInput): Promise<void> => {
  try {
    await Notification.create({
      user: input.userId,
      title: input.title,
      message: input.message,
      type: input.type,
      relatedRequest: input.relatedRequestId ?? null,
      isRead: false,
      readAt: null,
      dedupeKey: input.dedupeKey ?? null,
    });
  } catch (error) {
    // Retries may hit the dedupe unique index; treat as benign.
    if (isDuplicateKeyError(error)) return;
    console.warn("Notification emission failed:", error instanceof Error ? error.message : "unknown error");
  }
};
