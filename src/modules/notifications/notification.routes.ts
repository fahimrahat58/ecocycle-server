import { Router } from "express";
import { authenticate } from "../../middlewares/auth.middleware.js";
import { authorize } from "../../middlewares/role.middleware.js";
import * as notificationController from "./notification.controller.js";

const notificationRouter = Router();
notificationRouter.use(authenticate, authorize("CUSTOMER", "OPERATOR", "ADMIN"));
notificationRouter.get("/", notificationController.listMyNotifications);
notificationRouter.get("/unread-count", notificationController.getUnreadCount);
notificationRouter.patch("/:id/read", notificationController.markNotificationRead);
notificationRouter.patch("/read-all", notificationController.markAllNotificationsRead);

export { notificationRouter };
