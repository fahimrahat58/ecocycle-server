import { Router } from "express";
import { authenticate } from "../../middlewares/auth.middleware.js";
import { authorize } from "../../middlewares/role.middleware.js";
import * as operatorWorkflowController from "./operatorWorkflow.controller.js";

const adminOperatorRouter = Router();

adminOperatorRouter.use(authenticate, authorize("ADMIN"));
adminOperatorRouter.get("/", operatorWorkflowController.listAvailableOperators);
adminOperatorRouter.post("/", operatorWorkflowController.createOperator);
adminOperatorRouter.get("/:id", operatorWorkflowController.getOperatorById);
adminOperatorRouter.patch("/:id", operatorWorkflowController.updateOperator);
adminOperatorRouter.patch("/:id/active", operatorWorkflowController.setOperatorActive);
adminOperatorRouter.get("/:id/assignments", operatorWorkflowController.listOperatorAssignments);

const adminCollectionRequestRouter = Router();

adminCollectionRequestRouter.use(authenticate, authorize("ADMIN"));
adminCollectionRequestRouter.post("/:id/assign", operatorWorkflowController.assignOperator);
adminCollectionRequestRouter.post("/:id/reassign", operatorWorkflowController.reassignOperator);

const operatorCollectionRequestRouter = Router();

operatorCollectionRequestRouter.use(authenticate, authorize("OPERATOR"));
operatorCollectionRequestRouter.get("/", operatorWorkflowController.listMyAssignments);
operatorCollectionRequestRouter.get("/:id", operatorWorkflowController.getMyAssignment);
operatorCollectionRequestRouter.patch("/:id/status", operatorWorkflowController.updateAssignmentStatus);
operatorCollectionRequestRouter.post("/:id/complete", operatorWorkflowController.completeAssignment);

export {
  adminCollectionRequestRouter,
  adminOperatorRouter,
  operatorCollectionRequestRouter,
};
