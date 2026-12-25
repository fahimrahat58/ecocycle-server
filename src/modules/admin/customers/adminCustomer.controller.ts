import { asyncHandler } from "../../../utils/async-handler.js";
import { toObjectId, validate } from "../../../utils/validation.js";
import * as adminCustomerService from "./adminCustomer.service.js";
import { customerIdParamSchema, listCustomersQuerySchema } from "./adminCustomer.validation.js";

export const listCustomers = asyncHandler(async (req, res) => {
  const query = validate(listCustomersQuerySchema, req.query);
  const result = await adminCustomerService.listCustomers(query);
  res.json({
    success: true,
    message: "Customers retrieved successfully",
    data: { customers: result.customers, pagination: result.pagination },
  });
});

export const getCustomerById = asyncHandler(async (req, res) => {
  const { id } = validate(customerIdParamSchema, req.params);
  const customer = await adminCustomerService.getCustomerById(toObjectId(id, "customer id"));
  res.json({ success: true, message: "Customer retrieved successfully", data: customer });
});
