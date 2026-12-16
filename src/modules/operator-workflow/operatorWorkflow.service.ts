import { Types, type QueryFilter } from "mongoose";
import {
  CollectionRequest,
  User,
  type CollectionStatus,
  type ICollectionRequest,
  type IUser,
} from "../../models/index.js";
import { ApiError } from "../../utils/api-error.js";
import { escapeRegex } from "../../utils/validation.js";
import {
  buildPagination,
  loadCategorySummaries,
  serializeCollectionRequest,
  type CategorySummary,
  type CollectionRequestDocument,
  type CollectionRequestResponse,
  type PaginationMetadata,
} from "../collection-requests/collectionRequest.service.js";
import {
  OPERATOR_UPDATABLE_STATUSES,
  type AssignOperatorInput,
  type ListMyAssignmentsQuery,
  type ListOperatorsQuery,
  type UpdateAssignmentStatusInput,
} from "./operatorWorkflow.validation.js";

type OperatorUpdatableStatus = (typeof OPERATOR_UPDATABLE_STATUSES)[number];

type OperatorSummarySource = Pick<
  IUser,
  "name" | "email" | "role"
> & {
  _id: Types.ObjectId;
};

type CustomerSummarySource = Pick<IUser, "name"> & {
  _id: Types.ObjectId;
};

// An initial assignment starts from PENDING only. Reassignment may happen
// while work is active, but never after collection or in a terminal state.
const ASSIGNABLE_STATUSES: readonly CollectionStatus[] = ["PENDING"];
const REASSIGNABLE_STATUSES: readonly CollectionStatus[] = [
  "ASSIGNED",
  "IN_PROGRESS",
];

// The only status changes an operator may make. COMPLETED is intentionally
// excluded: there is no verification/payment rule that permits it yet.
const OPERATOR_TRANSITIONS: Record<
  OperatorUpdatableStatus,
  readonly CollectionStatus[]
> = {
  IN_PROGRESS: ["ASSIGNED"],
  COLLECTED: ["IN_PROGRESS"],
};

export interface OperatorSummary {
  id: string;
  name: string;
  email: string;
  role: "OPERATOR";
}

export interface CustomerSummary {
  id: string;
  name: string;
}

export interface OperatorAssignmentResponse extends CollectionRequestResponse {
  customer: CustomerSummary | null;
  assignedOperator: OperatorSummary | null;
}

export interface OperatorListResult {
  operators: OperatorSummary[];
  pagination: PaginationMetadata;
}

export interface AssignmentListResult {
  assignments: OperatorAssignmentResponse[];
  pagination: PaginationMetadata;
}

const serializeOperator = (
  operator: OperatorSummarySource,
): OperatorSummary => ({
  id: String(operator._id),
  name: operator.name,
  email: operator.email,
  role: "OPERATOR",
});

const serializeCustomer = (
  customer: CustomerSummarySource,
): CustomerSummary => ({
  id: String(customer._id),
  name: customer.name,
});

const loadOperatorSummaries = async (
  operatorIds: Types.ObjectId[],
): Promise<Map<string, OperatorSummary>> => {
  const uniqueIds = [...new Set(operatorIds.map((id) => id.toString()))];

  if (uniqueIds.length === 0) {
    return new Map();
  }

  const operators = await User.find({
    _id: { $in: uniqueIds },
    role: "OPERATOR",
  })
    .select("name email role")
    .lean();

  return new Map(
    operators.map((operator) => [
      String(operator._id),
      serializeOperator(operator),
    ]),
  );
};

const loadCustomerSummaries = async (
  customerIds: Types.ObjectId[],
): Promise<Map<string, CustomerSummary>> => {
  const uniqueIds = [...new Set(customerIds.map((id) => id.toString()))];

  if (uniqueIds.length === 0) {
    return new Map();
  }

  // Deliberately select only non-sensitive display data. Password hashes,
  // Better Auth account/session data, email and phone number are excluded.
  const customers = await User.find({
    _id: { $in: uniqueIds },
    role: "CUSTOMER",
  })
    .select("name")
    .lean();

  return new Map(
    customers.map((customer) => [
      String(customer._id),
      serializeCustomer(customer),
    ]),
  );
};

const loadAssignmentRelations = async (requests: CollectionRequestDocument[]) => {
  const [categories, customers, operators] = await Promise.all([
    loadCategorySummaries(requests.map((request) => request.wasteCategory)),
    loadCustomerSummaries(requests.map((request) => request.customer)),
    loadOperatorSummaries(
      requests.flatMap((request) =>
        request.assignedOperator ? [request.assignedOperator] : [],
      ),
    ),
  ]);

  return { categories, customers, operators };
};

const serializeAssignment = (
  request: CollectionRequestDocument,
  categories: Map<string, CategorySummary>,
  customers: Map<string, CustomerSummary>,
  operators: Map<string, OperatorSummary>,
): OperatorAssignmentResponse => {
  const base = serializeCollectionRequest(request, categories);

  return {
    ...base,
    customer: customers.get(String(request.customer)) ?? null,
    assignedOperator: operators.get(String(request.assignedOperator)) ?? null,
  };
};

const serializeAssignmentList = async (
  requests: CollectionRequestDocument[],
): Promise<OperatorAssignmentResponse[]> => {
  const { categories, customers, operators } =
    await loadAssignmentRelations(requests);

  return requests.map((request) =>
    serializeAssignment(request, categories, customers, operators),
  );
};

const ensureOperatorExists = async (
  operatorId: Types.ObjectId,
): Promise<OperatorSummary> => {
  const operator = await User.findOne({
    _id: operatorId,
    role: "OPERATOR",
  })
    .select("name email role")
    .lean();

  if (!operator) {
    throw new ApiError(
      400,
      "Operator not found or does not have the OPERATOR role",
    );
  }

  return serializeOperator(operator);
};

const getRequestState = async (requestId: Types.ObjectId) => {
  return CollectionRequest.findById(requestId)
    .select("collectionStatus assignedOperator")
    .lean();
};

const rejectTerminalAssignment = (status: CollectionStatus): void => {
  if (status === "CANCELLED") {
    throw new ApiError(409, "Cancelled requests cannot be assigned");
  }

  if (status === "COMPLETED") {
    throw new ApiError(409, "Completed requests cannot be assigned");
  }

  if (status === "COLLECTED") {
    throw new ApiError(409, "Collected requests cannot be reassigned");
  }
};

const ensureOwnedAssignmentForError = async (
  operatorId: Types.ObjectId,
  requestId: Types.ObjectId,
): Promise<void> => {
  const existing = await CollectionRequest.findById(requestId)
    .select("assignedOperator collectionStatus")
    .lean();

  if (
    !existing ||
    !existing.assignedOperator ||
    String(existing.assignedOperator) !== operatorId.toHexString()
  ) {
    throw new ApiError(404, "Assignment not found");
  }

  throw new ApiError(
    409,
    `Cannot change status while the request is ${existing.collectionStatus}`,
  );
};

export const listAvailableOperators = async (
  query: ListOperatorsQuery,
): Promise<OperatorListResult> => {
  const filter: QueryFilter<IUser> = { role: "OPERATOR" };

  if (query.search) {
    filter.name = { $regex: escapeRegex(query.search), $options: "i" };
  }

  const skip = (query.page - 1) * query.limit;

  const [operators, total] = await Promise.all([
    User.find(filter)
      .select("name email role")
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(query.limit)
      .lean(),
    User.countDocuments(filter),
  ]);

  return {
    operators: operators.map(serializeOperator),
    pagination: buildPagination(total, query.page, query.limit),
  };
};

export const assignOperator = async (
  requestId: Types.ObjectId,
  input: AssignOperatorInput,
): Promise<OperatorAssignmentResponse> => {
  const operatorId = new Types.ObjectId(input.operatorId);
  await ensureOperatorExists(operatorId);

  const existing = await getRequestState(requestId);

  if (!existing) {
    throw new ApiError(404, "Collection request not found");
  }

  rejectTerminalAssignment(existing.collectionStatus);

  if (existing.assignedOperator) {
    throw new ApiError(409, "This request already has an assigned operator");
  }

  const updated = await CollectionRequest.findOneAndUpdate(
    {
      _id: requestId,
      assignedOperator: null,
      collectionStatus: { $in: [...ASSIGNABLE_STATUSES] },
    },
    {
      $set: {
        assignedOperator: operatorId,
        collectionStatus: "ASSIGNED",
      },
    },
    { returnDocument: "after", runValidators: true },
  );

  if (!updated) {
    throw new ApiError(409, "Request is no longer available for assignment");
  }

  const relations = await loadAssignmentRelations([updated]);
  return serializeAssignment(
    updated,
    relations.categories,
    relations.customers,
    relations.operators,
  );
};

export const reassignOperator = async (
  requestId: Types.ObjectId,
  input: AssignOperatorInput,
): Promise<OperatorAssignmentResponse> => {
  const operatorId = new Types.ObjectId(input.operatorId);
  await ensureOperatorExists(operatorId);

  const existing = await getRequestState(requestId);

  if (!existing) {
    throw new ApiError(404, "Collection request not found");
  }

  rejectTerminalAssignment(existing.collectionStatus);

  if (!existing.assignedOperator) {
    throw new ApiError(409, "This request does not have an operator to reassign");
  }

  if (String(existing.assignedOperator) === operatorId.toHexString()) {
    throw new ApiError(409, "This operator is already assigned to the request");
  }

  // Only the operator reference changes. Status and all collection data stay
  // untouched so an in-progress job keeps its progress when ownership changes.
  const updated = await CollectionRequest.findOneAndUpdate(
    {
      _id: requestId,
      assignedOperator: existing.assignedOperator,
      collectionStatus: { $in: [...REASSIGNABLE_STATUSES] },
    },
    { $set: { assignedOperator: operatorId } },
    { returnDocument: "after", runValidators: true },
  );

  if (!updated) {
    throw new ApiError(409, "Request changed while reassigning operator");
  }

  const relations = await loadAssignmentRelations([updated]);
  return serializeAssignment(
    updated,
    relations.categories,
    relations.customers,
    relations.operators,
  );
};

export const listMyAssignments = async (
  operatorId: Types.ObjectId,
  query: ListMyAssignmentsQuery,
): Promise<AssignmentListResult> => {
  const filter: QueryFilter<ICollectionRequest> = {
    assignedOperator: operatorId,
  };

  if (query.status) {
    filter.collectionStatus = query.status;
  }

  const skip = (query.page - 1) * query.limit;

  const [requests, total] = await Promise.all([
    CollectionRequest.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(query.limit),
    CollectionRequest.countDocuments(filter),
  ]);

  return {
    assignments: await serializeAssignmentList(requests),
    pagination: buildPagination(total, query.page, query.limit),
  };
};

export const getMyAssignment = async (
  operatorId: Types.ObjectId,
  requestId: Types.ObjectId,
): Promise<OperatorAssignmentResponse> => {
  const request = await CollectionRequest.findOne({
    _id: requestId,
    assignedOperator: operatorId,
  });

  if (!request) {
    throw new ApiError(404, "Assignment not found");
  }

  const relations = await loadAssignmentRelations([request]);
  return serializeAssignment(
    request,
    relations.categories,
    relations.customers,
    relations.operators,
  );
};

export const updateAssignmentStatus = async (
  operatorId: Types.ObjectId,
  requestId: Types.ObjectId,
  input: UpdateAssignmentStatusInput,
): Promise<OperatorAssignmentResponse> => {
  const targetStatus = input.collectionStatus;
  const allowedFrom = OPERATOR_TRANSITIONS[targetStatus];

  const updated = await CollectionRequest.findOneAndUpdate(
    {
      _id: requestId,
      assignedOperator: operatorId,
      collectionStatus: { $in: [...allowedFrom] },
    },
    { $set: { collectionStatus: targetStatus } },
    { returnDocument: "after", runValidators: true },
  );

  if (!updated) {
    await ensureOwnedAssignmentForError(operatorId, requestId);
    throw new ApiError(409, "Status update failed");
  }

  const relations = await loadAssignmentRelations([updated]);
  return serializeAssignment(
    updated,
    relations.categories,
    relations.customers,
    relations.operators,
  );
};

// Collection completion means the waste was physically collected. It does not
// set COMPLETED, because no existing rule permits that transition yet.
export const completeAssignment = async (
  operatorId: Types.ObjectId,
  requestId: Types.ObjectId,
): Promise<OperatorAssignmentResponse> => {
  return updateAssignmentStatus(operatorId, requestId, {
    collectionStatus: "COLLECTED",
  });
};
