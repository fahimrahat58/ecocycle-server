import { Router } from "express";
import { authenticate } from "../../middlewares/auth.middleware.js";
import { createRateLimiter } from "../../middlewares/rateLimit.middleware.js";
import * as uploadsController from "./uploads.controller.js";

const uploadsRouter = Router();

uploadsRouter.use(
  authenticate,
  createRateLimiter({
    scope: "uploads",
    windowMs: 15 * 60_000,
    max: 30,
    methods: ["POST", "DELETE"],
  }),
);
uploadsRouter.post("/", uploadsController.createUpload);
uploadsRouter.get("/", uploadsController.listUploads);
uploadsRouter.delete("/:id", uploadsController.deleteUpload);

export { uploadsRouter };
