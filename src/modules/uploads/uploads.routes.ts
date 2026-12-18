import { Router } from "express";
import { authenticate } from "../../middlewares/auth.middleware.js";
import * as uploadsController from "./uploads.controller.js";

const uploadsRouter = Router();

uploadsRouter.use(authenticate);
uploadsRouter.post("/", uploadsController.createUpload);
uploadsRouter.get("/", uploadsController.listUploads);
uploadsRouter.delete("/:id", uploadsController.deleteUpload);

export { uploadsRouter };
