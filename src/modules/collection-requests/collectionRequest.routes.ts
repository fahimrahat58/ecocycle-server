import { Router } from "express";
import { authenticate } from "../../middlewares/auth.middleware.js";
import { authorize } from "../../middlewares/role.middleware.js";
import * as collectionRequestController from "./collectionRequest.controller.js";

const customerCollectionRequestRouter = Router();

customerCollectionRequestRouter.use(authenticate, authorize("CUSTOMER"));

customerCollectionRequestRouter.post(
  "/",
  collectionRequestController.createCollectionRequest,
);
customerCollectionRequestRouter.get(
  "/",
  collectionRequestController.listCollectionRequests,
);
customerCollectionRequestRouter.post(
  "/:id/cancel",
  collectionRequestController.cancelCollectionRequest,
);
customerCollectionRequestRouter.get(
  "/:id",
  collectionRequestController.getCollectionRequestById,
);

export { customerCollectionRequestRouter };
