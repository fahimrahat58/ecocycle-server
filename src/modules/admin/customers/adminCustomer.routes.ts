import { Router } from "express";
import { authenticate } from "../../../middlewares/auth.middleware.js";
import { authorize } from "../../../middlewares/role.middleware.js";
import * as adminCustomerController from "./adminCustomer.controller.js";

const adminCustomerRouter = Router();
adminCustomerRouter.use(authenticate, authorize("ADMIN"));
adminCustomerRouter.get("/", adminCustomerController.listCustomers);
adminCustomerRouter.get("/:id", adminCustomerController.getCustomerById);

export { adminCustomerRouter };
