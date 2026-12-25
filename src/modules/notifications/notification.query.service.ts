import type { Types } from "mongoose";
import { Notification } from "../../models/index.js";
import { ApiError } from "../../utils/api-error.js";
import { buildPagination } from "../collection-requests/collectionRequest.service.js";
import type { ListNotificationsQuery } from "./notification.validation.js";

const serializeNotification = (n: any) => ({
  id: String(n._id),
  title: n.title,
  message: n.message,
  type: n.type,
  relatedRequest: n.relatedRequest ? String(n.relatedRequest) : null,
  isRead: Boolean(n.isRead),
  readAt: n.readAt ?? null,
  createdAt: n.createdAt,
  updatedAt: n.updatedAt,
});

export const listMyNotifications = async (userId: Types.ObjectId, query: ListNotificationsQuery) => {
  const filter: Record<string, unknown> = { user: userId };
  if (query.unreadOnly === "true") filter.isRead = false;
  const skip = (query.page - 1) * query.limit;
  const [items, total, unreadCount] = await Promise.all([
    Notification.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(query.limit).lean(),
    Notification.countDocuments(filter),
    Notification.countDocuments({ user: userId, isRead: false }),
  ]);
  return {
    notifications: items.map(serializeNotification),
    unreadCount,
    pagination: buildPagination(total, query.page, query.limit),
  };
};

export const getUnreadCount = async (userId: Types.ObjectId) => {
  const unreadCount = await Notification.countDocuments({ user: userId, isRead: false });
  return { unreadCount };
};

export const markNotificationRead = async (userId: Types.ObjectId, notificationId: Types.ObjectId) => {
  const updated = await Notification.findOneAndUpdate(
    { _id: notificationId, user: userId },
    { $set: { isRead: true, readAt: new Date() } },
    { returnDocument: "after" },
  ).lean();
  if (!updated) throw new ApiError(404, "Notification not found");
  return serializeNotification(updated);
};

export const markAllNotificationsRead = async (userId: Types.ObjectId) => {
  const result = await Notification.updateMany(
    { user: userId, isRead: false },
    { $set: { isRead: true, readAt: new Date() } },
  );
  return { updatedCount: result.modifiedCount ?? 0 };
};
