import { Types } from "mongoose";
import { User } from "../../models/index.js";
import { ApiError } from "../../utils/api-error.js";

export const isOperatorActive = (user: { isActive?: boolean } | null | undefined): boolean =>
  user?.isActive !== false;

export const ensureActiveOperatorExistsForAssignment = async (
  operatorId: Types.ObjectId,
): Promise<void> => {
  const operator = await User.findOne({ _id: operatorId, role: "OPERATOR" }).select("isActive role").lean();
  if (!operator) {
    throw new ApiError(400, "Operator not found or does not have the OPERATOR role");
  }
  if (!isOperatorActive(operator)) {
    throw new ApiError(400, "Operator is inactive and cannot be assigned new work");
  }
};
