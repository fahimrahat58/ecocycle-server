import { Router } from "express";
import { authenticate } from "../../middlewares/auth.middleware.js";
import { authorize } from "../../middlewares/role.middleware.js";
import { createRateLimiter } from "../../middlewares/rateLimit.middleware.js";
import * as uploadsController from "./uploads.controller.js";

const uploadsRouter = Router();

// All three application roles have legitimate upload workflows (customer
// avatars/documents/waste photos, operator collection proofs, admin category
// images). Explicitly restrict to those known roles rather than any
// authenticated principal with an arbitrary role claim.
uploadsRouter.use(
  authenticate,
  authorize("CUSTOMER", "OPERATOR", "ADMIN"),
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
