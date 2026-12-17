import { Router } from "express";
import { authenticate } from "../../middlewares/auth.middleware.js";
import { authorize } from "../../middlewares/role.middleware.js";
import * as collectionRequestController from "./collectionRequest.controller.js";

const customerCollectionRequestRouter = Router();

customerCollectionRequestRouter.use(authenticate, authorize("CUSTOMER"));

customerCollectionRequestRouter.post("/", collectionRequestController.createCollectionRequest);
customerCollectionRequestRouter.get("/", collectionRequestController.listCollectionRequests);
customerCollectionRequestRouter.post("/:id/cancel", collectionRequestController.cancelCollectionRequest);
customerCollectionRequestRouter.get("/:id", collectionRequestController.getCollectionRequestById);

const adminCollectionRequestReadRouter = Router();

adminCollectionRequestReadRouter.use(authenticate, authorize("ADMIN"));
adminCollectionRequestReadRouter.get("/", collectionRequestController.listCollectionRequestsForAdmin);
adminCollectionRequestReadRouter.get("/:id", collectionRequestController.getCollectionRequestByIdForAdmin);
adminCollectionRequestReadRouter.post("/:id/approve", collectionRequestController.approveCollectionRequest);
adminCollectionRequestReadRouter.post("/:id/reject", collectionRequestController.rejectCollectionRequest);
adminCollectionRequestReadRouter.post("/:id/collected-weights", collectionRequestController.recordCollectedWeights);
adminCollectionRequestReadRouter.post("/:id/process-items", collectionRequestController.processCollectionItems);
adminCollectionRequestReadRouter.post("/:id/calculate-fee", collectionRequestController.calculateCollectionFee);
adminCollectionRequestReadRouter.post("/:id/complete", collectionRequestController.completeCollectionRequest);

export { adminCollectionRequestReadRouter, customerCollectionRequestRouter };
