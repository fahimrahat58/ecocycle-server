import { Router } from "express";
import { authenticate } from "../../middlewares/auth.middleware.js";
import { authorize } from "../../middlewares/role.middleware.js";
import * as aiController from "./ai.controller.js";

const aiRouter = Router();

aiRouter.use(authenticate, authorize("CUSTOMER"));
aiRouter.post("/chat", aiController.chat);

export { aiRouter };
