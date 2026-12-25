import type mongoose from "mongoose";
import type { Types } from "mongoose";
import { CollectionRequest, Payment, User } from "../../../models/index.js";
import { ApiError } from "../../../utils/api-error.js";
import { escapeRegex } from "../../../utils/validation.js";
import { buildPagination } from "../../collection-requests/collectionRequest.service.js";
import type { ListCustomersQuery } from "./adminCustomer.validation.js";

export interface AdminCustomerSummary {
  id: string;
  name: string;
  email: string;
  phoneNumber?: string;
  image?: string | null;
  isActive: boolean;
  createdAt?: Date;
  updatedAt?: Date;
  stats: {
    totalRequests: number;
    completedRequests: number;
    totalPaid: number;
  };
}

export interface AdminCustomerListResult {
  customers: AdminCustomerSummary[];
  pagination: ReturnType<typeof buildPagination>;
}

type CustomerSource = {
  _id: Types.ObjectId;
  name: string;
  email: string;
  phoneNumber?: string;
  image?: string | null;
  isActive?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
};

const isAccountActive = (user: Pick<CustomerSource, "isActive">): boolean => user.isActive !== false;

const serializeCustomer = (
  customer: CustomerSource,
  stats: AdminCustomerSummary["stats"],
): AdminCustomerSummary => ({
  id: String(customer._id),
  name: customer.name,
  email: customer.email,
  ...(customer.phoneNumber ? { phoneNumber: customer.phoneNumber } : {}),
  image: customer.image ?? null,
  isActive: isAccountActive(customer),
  ...(customer.createdAt ? { createdAt: customer.createdAt } : {}),
  ...(customer.updatedAt ? { updatedAt: customer.updatedAt } : {}),
  stats,
});

const loadCustomerStats = async (
  customerIds: Types.ObjectId[],
): Promise<Map<string, AdminCustomerSummary["stats"]>> => {
  const result = new Map<string, AdminCustomerSummary["stats"]>();
  if (customerIds.length === 0) return result;

  const [requestRows, paymentRows] = await Promise.all([
    CollectionRequest.aggregate<{
      _id: Types.ObjectId;
      totalRequests: number;
      completedRequests: number;
    }>([
      { $match: { customer: { $in: customerIds } } },
      {
        $group: {
          _id: "$customer",
          totalRequests: { $sum: 1 },
          completedRequests: {
            $sum: { $cond: [{ $eq: ["$collectionStatus", "COMPLETED"] }, 1, 0] },
          },
        },
      },
    ]),
    Payment.aggregate<{ _id: Types.ObjectId; totalPaid: number }>([
      { $match: { customer: { $in: customerIds }, paymentStatus: "SUCCEEDED" } },
      { $group: { _id: "$customer", totalPaid: { $sum: "$amount" } } },
    ]),
  ]);

  for (const id of customerIds) {
    result.set(String(id), { totalRequests: 0, completedRequests: 0, totalPaid: 0 });
  }
  for (const row of requestRows) {
    const current = result.get(String(row._id));
    if (current) {
      current.totalRequests = Number(row.totalRequests ?? 0);
      current.completedRequests = Number(row.completedRequests ?? 0);
    }
  }
  for (const row of paymentRows) {
    const current = result.get(String(row._id));
    if (current) current.totalPaid = Number(row.totalPaid ?? 0);
  }
  return result;
};

const sortSpecFor = (sort: ListCustomersQuery["sort"]): Record<string, 1 | -1> =>
  sort === "oldest"
    ? { createdAt: 1, _id: 1 }
    : sort === "name_asc"
      ? { name: 1, _id: 1 }
      : sort === "name_desc"
        ? { name: -1, _id: -1 }
        : { createdAt: -1, _id: -1 };

const zeroStats = (): AdminCustomerSummary["stats"] => ({
  totalRequests: 0,
  completedRequests: 0,
  totalPaid: 0,
});

/**
 * Sorts the full filtered customer set by request volume before paginating.
 * Sorting in memory after `skip/limit` would only reorder the current page,
 * so this aggregation joins request counts and applies the sort + pagination
 * at the database level.
 */
const listCustomersByRequestVolume = async (
  filter: Record<string, unknown>,
  direction: 1 | -1,
  skip: number,
  limit: number,
): Promise<CustomerSource[]> => {
  const pipeline: mongoose.PipelineStage[] = [
    { $match: { ...filter, role: "CUSTOMER" } },
    {
      $lookup: {
        from: CollectionRequest.collection.name,
        localField: "_id",
        foreignField: "customer",
        as: "requestDocs",
        pipeline: [{ $project: { _id: 1 } }],
      },
    },
    { $addFields: { requestCount: { $size: "$requestDocs" } } },
    { $sort: { requestCount: direction, _id: direction } },
    { $skip: skip },
    { $limit: limit },
    {
      $project: {
        name: 1,
        email: 1,
        phoneNumber: 1,
        image: 1,
        isActive: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    },
  ];

  return User.aggregate<CustomerSource>(pipeline);
};

export const listCustomers = async (query: ListCustomersQuery): Promise<AdminCustomerListResult> => {
  const filter: Record<string, unknown> = { role: "CUSTOMER" };

  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search), "i");
    filter.$or = [{ name: rx }, { email: rx }, { phoneNumber: rx }];
  }

  if (query.status === "inactive") {
    filter.isActive = false;
  } else if (!query.status || query.status === "active") {
    // Missing isActive means active for legacy accounts.
    filter.$and = [{ $or: [{ isActive: { $ne: false } }, { isActive: { $exists: false } }] }];
  }

  const skip = (query.page - 1) * query.limit;
  const sortByRequests = query.sort === "requests_desc" || query.sort === "requests_asc";

  const [customers, total] = await Promise.all([
    sortByRequests
      ? listCustomersByRequestVolume(filter, query.sort === "requests_asc" ? 1 : -1, skip, query.limit)
      : User.find(filter)
          .select("name email role isActive phoneNumber image createdAt updatedAt")
          .sort(sortSpecFor(query.sort))
          .skip(skip)
          .limit(query.limit)
          .lean<CustomerSource[]>(),
    User.countDocuments(filter),
  ]);

  const statsById = await loadCustomerStats(customers.map((customer) => customer._id));
  const serialized = customers.map((customer) =>
    serializeCustomer(customer, statsById.get(String(customer._id)) ?? zeroStats()),
  );

  return {
    customers: serialized,
    pagination: buildPagination(total, query.page, query.limit),
  };
};

export const getCustomerById = async (customerId: Types.ObjectId): Promise<AdminCustomerSummary> => {
  const customer = await User.findOne({ _id: customerId, role: "CUSTOMER" })
    .select("name email role isActive phoneNumber image createdAt updatedAt")
    .lean<CustomerSource | null>();

  if (!customer) throw new ApiError(404, "Customer not found");

  const statsById = await loadCustomerStats([customer._id]);
  return serializeCustomer(
    customer,
    statsById.get(String(customer._id)) ?? { totalRequests: 0, completedRequests: 0, totalPaid: 0 },
  );
};
