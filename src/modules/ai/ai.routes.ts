import { Router } from "express";
import { authenticate } from "../../middlewares/auth.middleware.js";
import { createRateLimiter } from "../../middlewares/rateLimit.middleware.js";
import { authorize } from "../../middlewares/role.middleware.js";
import * as aiController from "./ai.controller.js";

const aiRouter = Router();

aiRouter.use(
  authenticate,
  authorize("CUSTOMER"),
  createRateLimiter({
    scope: "ai-chat",
    windowMs: 15 * 60_000,
    max: 20,
    methods: ["POST"],
  }),
);
aiRouter.post("/chat", aiController.chat);

export { aiRouter };
