import mongoose, { Types, type QueryFilter } from "mongoose";
import { hashPassword } from "better-auth/crypto";
import {
  CollectionRequest,
  User,
  WasteCategory,
  type CollectionStatus,
  type ICollectionRequest,
  type IUser,
} from "../../models/index.js";
import { ApiError } from "../../utils/api-error.js";
import { assertNotPastScheduled } from "../../utils/schedule-time.js";
import { getDuplicateKeyValue, isDuplicateKeyError } from "../../utils/mongo-error.js";
import { formatRequestNumber } from "../../utils/request-display.js";
import { escapeRegex } from "../../utils/validation.js";
import {
  buildPagination,
  completeCollectionRequest,
  loadCategorySummaries,
  serializeCollectionRequest,
  type CategorySummary,
  type CollectionRequestDocument,
  type CollectionRequestResponse,
  type PaginationMetadata,
} from "../collection-requests/collectionRequest.service.js";
import { emitNotificationSafely } from "../notifications/notification.service.js";
import { nextRequiredStep } from "../collection-requests/workflow.js";
import {
  type AssignOperatorInput,
  type CreateOperatorInput,
  type ListMyAssignmentsQuery,
  type ListOperatorsQuery,
  type SetOperatorActiveInput,
  type UpdateAssignmentStatusInput,
  type UpdateOperatorInput,
} from "./operatorWorkflow.validation.js";

type OperatorSummarySource = Pick<IUser, "name" | "email" | "role"> & {
  _id: Types.ObjectId;
  isActive?: boolean;
  phoneNumber?: string;
  createdAt?: Date;
  updatedAt?: Date;
};

type CustomerSummarySource = Pick<IUser, "name"> & {
  _id: Types.ObjectId;
};

// Step 2 assigns the operator during approval; this standalone assignment is only
// for an APPROVED request that has no operator yet. It never changes the status.
const ASSIGNABLE_STATUSES: readonly CollectionStatus[] = ["APPROVED"];
// Reassignment is allowed before collection starts (APPROVED or SCHEDULED); ASSIGNED
// is kept only as a legacy alias for requests created by the old flow.
const REASSIGNABLE_STATUSES: readonly CollectionStatus[] = [
  "APPROVED",
  "ASSIGNED",
  "SCHEDULED",
];

export interface OperatorSummary {
  id: string;
  name: string;
  email: string;
  role: "OPERATOR";
  isActive: boolean;
  phoneNumber?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface CustomerSummary {
  id: string;
  name: string;
  email?: string;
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

export interface OperatorDetailResult {
  operator: OperatorSummary;
  stats: {
    totalAssigned: number;
    activeAssignments: number;
    collectedAssignments: number;
    completedAssignments: number;
  };
}

export const isOperatorActive = (user: Pick<IUser, "isActive"> | null | undefined): boolean =>
  user?.isActive !== false;

const serializeOperator = (operator: OperatorSummarySource): OperatorSummary => ({
  id: String(operator._id),
  name: operator.name,
  email: operator.email,
  role: "OPERATOR",
  isActive: isOperatorActive(operator),
  ...(operator.phoneNumber ? { phoneNumber: operator.phoneNumber } : {}),
  ...(operator.createdAt ? { createdAt: operator.createdAt } : {}),
  ...(operator.updatedAt ? { updatedAt: operator.updatedAt } : {}),
});

const serializeCustomer = (customer: CustomerSummarySource): CustomerSummary => ({
  id: String(customer._id),
  name: customer.name,
  ...(typeof (customer as any).email === "string" && (customer as any).email
    ? { email: (customer as any).email }
    : {}),
});

const loadOperatorSummaries = async (
  operatorIds: Types.ObjectId[],
): Promise<Map<string, OperatorSummary>> => {
  const uniqueIds = [...new Set(operatorIds.map((id) => id.toString()))];
  if (uniqueIds.length === 0) return new Map();

  const operators = await User.find({ _id: { $in: uniqueIds }, role: "OPERATOR" })
    .select("name email role isActive phoneNumber createdAt updatedAt")
    .lean();

  return new Map(operators.map((operator) => [String(operator._id), serializeOperator(operator as OperatorSummarySource)]));
};

const loadCustomerSummaries = async (
  customerIds: Types.ObjectId[],
): Promise<Map<string, CustomerSummary>> => {
  const uniqueIds = [...new Set(customerIds.map((id) => id.toString()))];
  if (uniqueIds.length === 0) return new Map();

  const customers = await User.find({ _id: { $in: uniqueIds }, role: "CUSTOMER" })
    .select("name email")
    .lean();

  return new Map(customers.map((customer) => [String(customer._id), serializeCustomer(customer as CustomerSummarySource)]));
};

const collectCategoryIds = (request: CollectionRequestDocument | any): Types.ObjectId[] => {
  const ids: Types.ObjectId[] = [];
  if (request.wasteCategory) ids.push(request.wasteCategory as Types.ObjectId);
  if (Array.isArray(request.items)) {
    for (const item of request.items) if (item?.wasteCategory) ids.push(item.wasteCategory as Types.ObjectId);
  }
  return ids;
};

const loadAssignmentRelations = async (requests: CollectionRequestDocument[]) => {
  const [categories, customers, operators] = await Promise.all([
    loadCategorySummaries(requests.flatMap((request) => collectCategoryIds(request))),
    loadCustomerSummaries(requests.map((request) => request.customer)),
    loadOperatorSummaries(
      requests.flatMap((request) => (request.assignedOperator ? [request.assignedOperator] : [])),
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
  const { categories, customers, operators } = await loadAssignmentRelations(requests);
  return requests.map((request) => serializeAssignment(request, categories, customers, operators));
};

const ensureOperatorRecordExists = async (operatorId: Types.ObjectId) => {
  const operator = await User.findOne({ _id: operatorId, role: "OPERATOR" })
    .select("name email role isActive phoneNumber createdAt updatedAt")
    .lean();
  if (!operator) {
    throw new ApiError(400, "Operator not found or does not have the OPERATOR role");
  }
  return operator as OperatorSummarySource;
};

const ensureActiveOperatorExists = async (operatorId: Types.ObjectId): Promise<OperatorSummary> => {
  const operator = await ensureOperatorRecordExists(operatorId);
  if (!isOperatorActive(operator)) {
    throw new ApiError(400, "Operator is inactive and cannot be assigned new work");
  }
  return serializeOperator(operator);
};

export const ensureActiveOperatorAccess = async (operatorId: Types.ObjectId): Promise<void> => {
  const operator = await User.findOne({ _id: operatorId, role: "OPERATOR" }).select("isActive role").lean();
  if (!operator || !isOperatorActive(operator)) {
    throw new ApiError(403, "Operator account is inactive");
  }
};

const buildAssignmentFilter = async (
  operatorId: Types.ObjectId,
  query: ListMyAssignmentsQuery,
): Promise<QueryFilter<ICollectionRequest>> => {
  const filter: QueryFilter<ICollectionRequest> = { assignedOperator: operatorId };
  if (query.status) filter.collectionStatus = query.status;

  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search), "i");
    const term = query.search.trim();
    const fullId = /^[0-9a-fA-F]{24}$/.test(term) ? new Types.ObjectId(term) : null;
    // Request numbers shown in the UI are the last 8 hex characters of the id.
    const shortNumber = term.replace(/^#/, "").toLowerCase();
    const shortIdPattern = !fullId && /^[0-9a-f]{8}$/.test(shortNumber) ? shortNumber : null;
    const [customers, categories, shortIdMatches] = await Promise.all([
      User.find({ name: rx, role: "CUSTOMER" }).select("_id").lean(),
      WasteCategory.find({ name: rx }).select("_id").lean(),
      shortIdPattern
        ? CollectionRequest.find({
            assignedOperator: operatorId,
            $expr: {
              $regexMatch: {
                input: { $toLower: { $toString: "$_id" } },
                regex: `${shortIdPattern}$`,
              },
            },
          })
            .select("_id")
            .limit(50)
            .lean()
        : Promise.resolve([]),
    ]);

    const clauses: QueryFilter<ICollectionRequest>[] = [
      { wasteDetails: rx },
      { pickupAddress: rx },
      { additionalNotes: rx },
    ];
    if (fullId) {
      clauses.push({ _id: fullId });
    }
    if (shortIdMatches.length > 0) {
      clauses.push({ _id: { $in: shortIdMatches.map((m) => m._id as Types.ObjectId) } });
    }
    if (customers.length > 0) {
      clauses.push({ customer: { $in: customers.map((c) => c._id) } });
    }
    if (categories.length > 0) {
      const categoryIds = categories.map((c) => c._id);
      clauses.push({ wasteCategory: { $in: categoryIds } });
      clauses.push({ "items.wasteCategory": { $in: categoryIds } });
    }
    filter.$and = [...(filter.$and ?? []), { $or: clauses }];
  }

  return filter;
};

const assignmentSort = (query: ListMyAssignmentsQuery) =>
  query.sort === "oldest"
    ? ({ createdAt: 1, _id: 1 } as const)
    : ({ createdAt: -1, _id: -1 } as const);

const getRequestState = async (requestId: Types.ObjectId) => {
  return CollectionRequest.findById(requestId)
    .select("collectionStatus assignedOperator customer")
    .lean();
};

const rejectTerminalAssignment = (status: CollectionStatus): void => {
  if (status === "CANCELLED") throw new ApiError(409, "Cancelled requests cannot be assigned");
  if (status === "COMPLETED") throw new ApiError(409, "Completed requests cannot be assigned");
  if (status === "COLLECTED") throw new ApiError(409, "Collected requests cannot be reassigned");
  if (status === "REJECTED") throw new ApiError(409, "Rejected requests cannot be assigned");
};

const ensureOwnedAssignmentForError = async (
  operatorId: Types.ObjectId,
  requestId: Types.ObjectId,
): Promise<void> => {
  const existing = await CollectionRequest.findById(requestId)
    .select("assignedOperator collectionStatus")
    .lean();

  if (!existing || !existing.assignedOperator || String(existing.assignedOperator) !== operatorId.toHexString()) {
    throw new ApiError(404, "Assignment not found");
  }
  throw new ApiError(
    409,
    `Cannot perform this action while the request is ${existing.collectionStatus}. Next required step: ${nextRequiredStep(existing.collectionStatus)}.`,
  );
};

export const listAvailableOperators = async (query: ListOperatorsQuery): Promise<OperatorListResult> => {
  const filter: QueryFilter<IUser> = { role: "OPERATOR" };
  const andClauses: QueryFilter<IUser>[] = [];

  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search), "i");
    andClauses.push({ $or: [{ name: rx }, { email: rx }, { phoneNumber: rx }] });
  }

  if (query.activeOnly === "true" || query.active === "true") {
    andClauses.push({ $or: [{ isActive: { $ne: false } }, { isActive: { $exists: false } }] });
  } else if (query.active === "false") {
    filter.isActive = false;
  }

  if (andClauses.length > 0) {
    filter.$and = andClauses;
  }

  const skip = (query.page - 1) * query.limit;
  const operatorSort: Record<string, 1 | -1> =
    query.sort === "oldest"
      ? { createdAt: 1, _id: 1 }
      : query.sort === "name_asc"
        ? { name: 1, _id: 1 }
        : query.sort === "name_desc"
          ? { name: -1, _id: -1 }
          : query.sort === "status_asc"
            ? { isActive: -1, createdAt: -1, _id: -1 }
            : query.sort === "status_desc"
              ? { isActive: 1, createdAt: -1, _id: -1 }
              : { createdAt: -1, _id: -1 };
  const [operators, total] = await Promise.all([
    User.find(filter)
      .select("name email role isActive phoneNumber createdAt updatedAt")
      .sort(operatorSort)
      .skip(skip)
      .limit(query.limit)
      .lean(),
    User.countDocuments(filter),
  ]);

  return {
    operators: operators.map((operator) => serializeOperator(operator as OperatorSummarySource)),
    pagination: buildPagination(total, query.page, query.limit),
  };
};

export const getOperatorById = async (operatorId: Types.ObjectId): Promise<OperatorDetailResult> => {
  const operator = await ensureOperatorRecordExists(operatorId);
  const [totalAssigned, activeAssignments, collectedAssignments, completedAssignments] = await Promise.all([
    CollectionRequest.countDocuments({ assignedOperator: operatorId }),
    CollectionRequest.countDocuments({ assignedOperator: operatorId, collectionStatus: { $in: ["APPROVED", "ASSIGNED", "SCHEDULED", "IN_PROGRESS"] } }),
    CollectionRequest.countDocuments({ assignedOperator: operatorId, collectionStatus: { $in: ["COLLECTED", "AWAITING_PAYMENT", "PAID"] } }),
    CollectionRequest.countDocuments({ assignedOperator: operatorId, collectionStatus: "COMPLETED" }),
  ]);
  return {
    operator: serializeOperator(operator),
    stats: { totalAssigned, activeAssignments, collectedAssignments, completedAssignments },
  };
};

export const listOperatorAssignmentsForAdmin = async (
  operatorId: Types.ObjectId,
  query: ListMyAssignmentsQuery,
): Promise<AssignmentListResult> => {
  await ensureOperatorRecordExists(operatorId);
  // Admin may view assignments for inactive operators too; do NOT require active operator access.
  const filter = await buildAssignmentFilter(operatorId, query);
  const skip = (query.page - 1) * query.limit;
  const [requests, total] = await Promise.all([
    CollectionRequest.find(filter).sort(assignmentSort(query)).skip(skip).limit(query.limit),
    CollectionRequest.countDocuments(filter),
  ]);
  return {
    assignments: await serializeAssignmentList(requests),
    pagination: buildPagination(total, query.page, query.limit),
  };
};

const createOperatorInBetterAuthCollections = async (input: CreateOperatorInput) => {
  const db = mongoose.connection.db;
  if (!db) throw new ApiError(500, "Database is not available");

  const users = db.collection("user");
  const accounts = db.collection("account");
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  const phoneNumber = input.phoneNumber?.trim();

  const existing = await users.findOne({ email }, { projection: { _id: 1 } });
  if (existing) {
    throw new ApiError(409, "An account with this email already exists", { field: "email" });
  }

  const now = new Date();
  const userId = new Types.ObjectId();
  const userDoc: Record<string, unknown> = {
    _id: userId,
    name,
    email,
    emailVerified: false,
    image: null,
    role: "OPERATOR",
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };
  if (phoneNumber) userDoc.phoneNumber = phoneNumber;

  // Hash before insert; never persist plaintext.
  const passwordHash = await hashPassword(input.password);

  const session = await mongoose.startSession();
  try {
    let created = false;
    try {
      await session.withTransaction(async () => {
        await users.insertOne(userDoc, { session });
        await accounts.insertOne(
          {
            accountId: userId.toString(),
            providerId: "credential",
            userId,
            password: passwordHash,
            createdAt: now,
            updatedAt: now,
          },
          { session },
        );
      });
      created = true;
    } catch (txError) {
      // Standalone MongoDB (common in dev/test) may not support transactions.
      const msg = txError instanceof Error ? txError.message : "";
      if (!/Transaction numbers are only allowed|replica set|mongos/i.test(msg)) {
        throw txError;
      }
      await users.insertOne(userDoc);
      try {
        await accounts.insertOne({
          accountId: userId.toString(),
          providerId: "credential",
          userId,
          password: passwordHash,
          createdAt: now,
          updatedAt: now,
        });
      } catch (accountError) {
        await users.deleteOne({ _id: userId });
        throw accountError;
      }
      created = true;
    }

    if (!created) throw new ApiError(500, "Failed to create operator");
  } finally {
    await session.endSession();
  }

  return {
    _id: userId,
    name,
    email,
    role: "OPERATOR" as const,
    isActive: true,
    ...(phoneNumber ? { phoneNumber } : {}),
    createdAt: now,
    updatedAt: now,
  };
};

export const createOperator = async (input: CreateOperatorInput): Promise<OperatorSummary> => {
  try {
    const created = await createOperatorInBetterAuthCollections(input);
    return serializeOperator(created);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const value = getDuplicateKeyValue(error);
      if (value && value.includes("@")) {
        throw new ApiError(409, "An account with this email already exists", { field: "email" });
      }
      throw new ApiError(409, "Operator could not be created because a unique field already exists");
    }
    throw error;
  }
};

export const updateOperator = async (
  operatorId: Types.ObjectId,
  input: UpdateOperatorInput,
): Promise<OperatorSummary> => {
  const existing = await ensureOperatorRecordExists(operatorId);
  const update: Record<string, unknown> = {};
  if (input.name !== undefined) update.name = input.name.trim();
  if (input.email !== undefined) {
    const email = input.email.trim().toLowerCase();
    const conflict = await User.findOne({ _id: { $ne: operatorId }, email }).select("_id").lean();
    if (conflict) throw new ApiError(409, "An account with this email already exists", { field: "email" });
    update.email = email;
  }
  if (input.phoneNumber !== undefined) {
    const phone = input.phoneNumber === null ? undefined : input.phoneNumber.trim();
    if (phone) update.phoneNumber = phone;
    else update.phoneNumber = undefined;
  }

  const updated = await User.findOneAndUpdate(
    { _id: operatorId, role: "OPERATOR" },
    { $set: update },
    { returnDocument: "after", runValidators: true },
  )
    .select("name email role isActive phoneNumber createdAt updatedAt")
    .lean();

  if (!updated) throw new ApiError(404, "Operator not found");
  return serializeOperator(updated as OperatorSummarySource);
};

export const setOperatorActive = async (
  operatorId: Types.ObjectId,
  input: SetOperatorActiveInput,
): Promise<OperatorSummary> => {
  await ensureOperatorRecordExists(operatorId);
  const updated = await User.findOneAndUpdate(
    { _id: operatorId, role: "OPERATOR" },
    { $set: { isActive: input.isActive } },
    { returnDocument: "after", runValidators: true },
  )
    .select("name email role isActive phoneNumber createdAt updatedAt")
    .lean();

  if (!updated) throw new ApiError(404, "Operator not found");
  return serializeOperator(updated as OperatorSummarySource);
};

export const deleteOperator = async (
  operatorId: Types.ObjectId,
): Promise<{ action: "deleted" | "deactivated"; operatorId: string; referenceCount: number }> => {
  const operator = await ensureOperatorRecordExists(operatorId);
  const referenceCount = await CollectionRequest.countDocuments({ assignedOperator: operatorId });

  // Safe default: never hard-delete operator/auth records. Deactivate instead so
  // assignment history and audit references remain intact.
  if (isOperatorActive(operator)) {
    await User.updateOne({ _id: operatorId, role: "OPERATOR" }, { $set: { isActive: false } });
  }

  return {
    action: "deactivated",
    operatorId: String(operatorId),
    referenceCount,
  };
};

export const assignOperator = async (
  requestId: Types.ObjectId,
  input: AssignOperatorInput,
): Promise<OperatorAssignmentResponse> => {
  const operatorId = new Types.ObjectId(input.operatorId);
  const activeOperator = await ensureActiveOperatorExists(operatorId);
  const existing = await getRequestState(requestId);

  if (!existing) throw new ApiError(404, "Collection request not found");
  rejectTerminalAssignment(existing.collectionStatus);
  if (existing.assignedOperator) throw new ApiError(409, "This request already has an assigned operator");

  const updated = await CollectionRequest.findOneAndUpdate(
    {
      _id: requestId,
      assignedOperator: null,
      collectionStatus: { $in: [...ASSIGNABLE_STATUSES] },
    },
    { $set: { assignedOperator: operatorId } },
    { returnDocument: "after", runValidators: true },
  );

  if (!updated) {
    const latest = await getRequestState(requestId);
    if (!latest) throw new ApiError(404, "Collection request not found");
    rejectTerminalAssignment(latest.collectionStatus);
    if (latest.assignedOperator) throw new ApiError(409, "This request already has an assigned operator");
    if (latest.collectionStatus === "REQUESTED" || latest.collectionStatus === "PENDING") {
      throw new ApiError(
        409,
        "This request must be approved first. Approve the request with an active operator assigned. Next required step: admin approval with operator assignment.",
      );
    }
    throw new ApiError(
      409,
      `Request cannot be assigned while it is ${latest.collectionStatus}. Next required step: ${nextRequiredStep(latest.collectionStatus)}.`,
    );
  }

  await emitNotificationSafely({
    userId: operatorId,
    title: "New collection assignment",
    message: `You were assigned to collection request ${formatRequestNumber(updated._id)}.`,
    type: "OPERATOR_ASSIGNED",
    relatedRequestId: updated._id as Types.ObjectId,
    dedupeKey: `collection-request:${String(updated._id)}:assigned:${operatorId.toHexString()}`,
  });

  const relations = await loadAssignmentRelations([updated]);
  // Ensure active operator summary is present even if lookup races oddly.
  const serialized = serializeAssignment(updated, relations.categories, relations.customers, relations.operators);
  if (!serialized.assignedOperator) serialized.assignedOperator = activeOperator;
  return serialized;
};

export const reassignOperator = async (
  requestId: Types.ObjectId,
  input: AssignOperatorInput,
): Promise<OperatorAssignmentResponse> => {
  const operatorId = new Types.ObjectId(input.operatorId);
  const activeOperator = await ensureActiveOperatorExists(operatorId);
  const existing = await getRequestState(requestId);

  if (!existing) throw new ApiError(404, "Collection request not found");
  rejectTerminalAssignment(existing.collectionStatus);
  if (!existing.assignedOperator) throw new ApiError(409, "This request does not have an operator to reassign");
  if (String(existing.assignedOperator) === operatorId.toHexString()) {
    throw new ApiError(409, "This operator is already assigned to the request");
  }

  const previousOperatorId = existing.assignedOperator as Types.ObjectId;
  const updated = await CollectionRequest.findOneAndUpdate(
    {
      _id: requestId,
      assignedOperator: previousOperatorId,
      collectionStatus: { $in: [...REASSIGNABLE_STATUSES] },
    },
    { $set: { assignedOperator: operatorId } },
    { returnDocument: "after", runValidators: true },
  );

  if (!updated) throw new ApiError(409, "Request changed while reassigning operator");

  await emitNotificationSafely({
    userId: operatorId,
    title: "Collection request reassigned to you",
    message: `You were assigned to collection request ${formatRequestNumber(updated._id)}.`,
    type: "OPERATOR_ASSIGNED",
    relatedRequestId: updated._id as Types.ObjectId,
    dedupeKey: `collection-request:${String(updated._id)}:assigned:${operatorId.toHexString()}`,
  });
  if (String(previousOperatorId) !== operatorId.toHexString()) {
    await emitNotificationSafely({
      userId: previousOperatorId,
      title: "Collection request reassigned",
      message: `Collection request ${formatRequestNumber(updated._id)} was reassigned to another operator.`,
      type: "OPERATOR_REASSIGNED",
      relatedRequestId: updated._id as Types.ObjectId,
      dedupeKey: `collection-request:${String(updated._id)}:reassigned-away:${String(previousOperatorId)}:${operatorId.toHexString()}`,
    });
  }
  // Notify the customer that their assigned operator changed.
  if (updated.customer) {
    await emitNotificationSafely({
      userId: updated.customer as Types.ObjectId,
      title: "Pickup operator updated",
      message: `Collection request ${formatRequestNumber(updated._id)} has been reassigned to ${activeOperator.name}.`,
      type: "OPERATOR_REASSIGNED",
      relatedRequestId: updated._id as Types.ObjectId,
      dedupeKey: `collection-request:${String(updated._id)}:reassigned-customer:${String(previousOperatorId)}:${operatorId.toHexString()}`,
    });
  }

  const relations = await loadAssignmentRelations([updated]);
  const serialized = serializeAssignment(updated, relations.categories, relations.customers, relations.operators);
  if (!serialized.assignedOperator) serialized.assignedOperator = activeOperator;
  return serialized;
};

export const listMyAssignments = async (
  operatorId: Types.ObjectId,
  query: ListMyAssignmentsQuery,
): Promise<AssignmentListResult> => {
  await ensureActiveOperatorAccess(operatorId);
  const filter = await buildAssignmentFilter(operatorId, query);
  const skip = (query.page - 1) * query.limit;
  const [requests, total] = await Promise.all([
    CollectionRequest.find(filter).sort(assignmentSort(query)).skip(skip).limit(query.limit),
    CollectionRequest.countDocuments(filter),
  ]);
  return {
    assignments: await serializeAssignmentList(requests),
    pagination: buildPagination(total, query.page, query.limit),
  };
};

export const scheduleAssignment = async (
  operatorId: Types.ObjectId,
  requestId: Types.ObjectId,
  input: { confirmedPickupDate: Date; confirmedPickupTime: string; notes?: string },
): Promise<OperatorAssignmentResponse> => {
  await ensureActiveOperatorAccess(operatorId);
  const now = new Date();
  // Server-side (Bangladesh-time) guard: cannot schedule pickup in the past.
  assertNotPastScheduled({ scheduledDate: input.confirmedPickupDate, scheduledTime: input.confirmedPickupTime, now, actionLabel: "Scheduling" });
  // Step 3: only the assigned operator can confirm the pickup schedule, and only
  // on an APPROVED request. ASSIGNED is accepted only as a legacy alias.
  const updated = await CollectionRequest.findOneAndUpdate(
    {
      _id: requestId,
      assignedOperator: operatorId,
      collectionStatus: { $in: ["APPROVED", "ASSIGNED"] },
    },
    {
      $set: {
        collectionStatus: "SCHEDULED",
        confirmedPickupDate: input.confirmedPickupDate,
        confirmedPickupTime: input.confirmedPickupTime,
        scheduledAt: now,
        scheduledBy: operatorId,
        // Keep the operator's schedule note separate from the customer's
        // original additionalNotes so instructions are never overwritten.
        ...(input.notes !== undefined ? { scheduleNotes: input.notes.trim() || null } : {}),
      },
    },
    { returnDocument: "after", runValidators: true },
  );
  if (!updated) {
    await ensureOwnedAssignmentForError(operatorId, requestId);
    throw new ApiError(409, "Pickup could not be scheduled for this request");
  }
  // (The schedule is only reachable from APPROVED; a SCHEDULED request can be
  // rescheduled by the same operator through this same guard only if still APPROVED.)
  await emitNotificationSafely({
    userId: updated.customer as Types.ObjectId,
    title: "Pickup scheduled",
    message: `Pickup for collection request ${formatRequestNumber(updated._id)} has been scheduled for ${input.confirmedPickupDate.toISOString().slice(0,10)} ${input.confirmedPickupTime}.`,
    type: "PICKUP_SCHEDULED" as any,
    relatedRequestId: updated._id as Types.ObjectId,
    dedupeKey: `collection-request:${String(updated._id)}:scheduled:${input.confirmedPickupDate.toISOString().slice(0,10)}:${input.confirmedPickupTime}:customer:${String(updated.customer)}`,
  });
  const relations = await loadAssignmentRelations([updated]);
  return serializeAssignment(updated, relations.categories, relations.customers, relations.operators);
};

export const getMyAssignment = async (
  operatorId: Types.ObjectId,
  requestId: Types.ObjectId,
): Promise<OperatorAssignmentResponse> => {
  await ensureActiveOperatorAccess(operatorId);
  const request = await CollectionRequest.findOne({ _id: requestId, assignedOperator: operatorId });
  if (!request) throw new ApiError(404, "Assignment not found");
  const relations = await loadAssignmentRelations([request]);
  return serializeAssignment(request, relations.categories, relations.customers, relations.operators);
};

export const updateAssignmentStatus = async (
  operatorId: Types.ObjectId,
  requestId: Types.ObjectId,
  input: UpdateAssignmentStatusInput,
): Promise<OperatorAssignmentResponse> => {
  await ensureActiveOperatorAccess(operatorId);
  const current = await CollectionRequest.findOne({ _id: requestId, assignedOperator: operatorId })
    .select("collectionStatus")
    .lean();
  if (!current) throw new ApiError(404, "Assignment not found");
  const targetStatus = input.collectionStatus;
  if (targetStatus === "SCHEDULED") {
    // Require explicit confirmed schedule details via /schedule endpoint.
    throw new ApiError(400, "Use the schedule endpoint to confirm pickup date and time slot");
  }
  if (targetStatus === "IN_PROGRESS") {
    // Legacy status removed from the strict workflow: collection is recorded directly
    // with actual weights once the scheduled pickup time has arrived.
    throw new ApiError(
      409,
      `IN_PROGRESS is not part of the EcoCycle workflow. Next required step: ${nextRequiredStep(current.collectionStatus)}.`,
    );
  }
  // COLLECTED cannot be set directly: the collected-weights endpoint validates every
  // category and calculates the final fee atomically.
  throw new ApiError(
    409,
    `Collection must be recorded through the collected-weights endpoint so weights and the final fee are validated. Next required step: ${nextRequiredStep(current.collectionStatus)}.`,
  );
};

export const completeAssignment = async (
  operatorId: Types.ObjectId,
  requestId: Types.ObjectId,
): Promise<OperatorAssignmentResponse> => {
  await ensureActiveOperatorAccess(operatorId);
  // Step 8 guards live in completeCollectionRequest: assigned operator only,
  // request must be PAID with verified payment and every category processed.
  await completeCollectionRequest(requestId, operatorId, "OPERATOR");
  return getMyAssignment(operatorId, requestId);
};

