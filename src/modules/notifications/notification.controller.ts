import type { Request } from "express";
import type { Types } from "mongoose";
import { ApiError } from "../../utils/api-error.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { toObjectId, validate } from "../../utils/validation.js";
import { listNotificationsQuerySchema, notificationIdParamSchema } from "./notification.validation.js";
import * as notificationQueryService from "./notification.query.service.js";

const getUserId = (req: Request): Types.ObjectId => {
  const userId = req.user?.id;
  if (!userId) throw new ApiError(401, "Authentication required");
  return toObjectId(userId, "user id");
};

export const listMyNotifications = asyncHandler(async (req, res) => {
  const query = validate(listNotificationsQuerySchema, req.query);
  const result = await notificationQueryService.listMyNotifications(getUserId(req), query);
  res.json({ success: true, message: "Notifications retrieved successfully", data: result });
});

export const getUnreadCount = asyncHandler(async (req, res) => {
  const result = await notificationQueryService.getUnreadCount(getUserId(req));
  res.json({ success: true, message: "Unread notification count retrieved successfully", data: result });
});

export const markNotificationRead = asyncHandler(async (req, res) => {
  const { id } = validate(notificationIdParamSchema, req.params);
  const notification = await notificationQueryService.markNotificationRead(getUserId(req), toObjectId(id, "notification id"));
  res.json({ success: true, message: "Notification marked as read", data: notification });
});

export const markAllNotificationsRead = asyncHandler(async (req, res) => {
  const result = await notificationQueryService.markAllNotificationsRead(getUserId(req));
  res.json({ success: true, message: "Notifications marked as read", data: result });
});
