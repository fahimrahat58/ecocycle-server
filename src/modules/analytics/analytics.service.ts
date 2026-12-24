import type { Types } from "mongoose";
import {
  CollectionRequest,
  Payment,
  User,
  WasteCategory,
  COLLECTION_STATUSES,
  PAYMENT_STATUSES,
  type CollectionStatus,
  type PaymentStatus,
  type RequestPaymentStatus,
} from "../../models/index.js";
import { toObjectId } from "../../utils/validation.js";
import { loadCategorySummaries, type CategorySummary } from "../collection-requests/collectionRequest.service.js";

type AnalyticRequestItem = {
  wasteCategory: Types.ObjectId;
  actualCollectedWeight?: number | null;
  recyclableQuantity?: number | null;
  nonRecyclableQuantity?: number | null;
};

type AnalyticRequest = {
  _id: Types.ObjectId;
  collectionStatus: CollectionStatus;
  paymentStatus: RequestPaymentStatus;
  wasteCategory: Types.ObjectId;
  items?: AnalyticRequestItem[] | null;
  createdAt: Date;
};

type AnalyticPayment = {
  _id: Types.ObjectId;
  amount: number;
  paymentStatus: PaymentStatus;
  createdAt: Date;
};

interface StatusCount {
  status: string;
  count: number;
}

interface MonthCount {
  month: string;
  count: number;
}

interface MonthAmount {
  month: string;
  amount: number;
}

interface CategoryAccumulator {
  categoryId: string;
  requestCount: number;
  collectedWeight: number;
  recycledQuantity: number;
  nonRecyclableQuantity: number;
}

export interface AdminAnalyticsSummary {
  totalCustomers: number;
  totalRequests: number;
  pendingRequests: number;
  scheduledRequests: number;
  completedRequests: number;
  collectedRequests: number;
  paidRequests: number;
  totalWasteCollected: number;
  totalRecycledWaste: number;
  totalNonRecyclableWaste: number;
  totalRevenue: number;
  totalOperators: number;
  activeCategories: number;
}

export interface AdminAnalyticsData {
  summary: AdminAnalyticsSummary;
  statusBreakdown: StatusCount[];
  monthlyRequests: MonthCount[];
  monthlyRevenue: MonthAmount[];
  monthlyWasteCollected: MonthAmount[];
  categoryBreakdown: Array<{
    categoryId: string;
    categoryName: string;
    requestCount: number;
    collectedWeight: number;
  }>;
  paymentBreakdown: Array<{ status: string; count: number; amount: number }>;
}

export interface CustomerAnalyticsSummary {
  totalRequests: number;
  completedRequests: number;
  pendingRequests: number;
  totalPaid: number;
  totalRecycled: number;
  totalNonRecyclable: number;
}

export interface CustomerAnalyticsData {
  summary: CustomerAnalyticsSummary;
  statusBreakdown: StatusCount[];
  monthlyRequests: MonthCount[];
  categoryBreakdown: Array<{
    categoryId: string;
    categoryName: string;
    requestCount: number;
    recycledQuantity: number;
    nonRecyclableQuantity: number;
  }>;
}

export interface OperatorAnalyticsSummary {
  totalAssignments: number;
  // Assigned but not yet scheduled: APPROVED/ASSIGNED.
  newAssignments: number;
  scheduledAssignments: number;
  completedAssignments: number;
  collectedAssignments: number;
  inProgressAssignments: number;
  totalCollectedWeight: number;
}

export interface OperatorAnalyticsData {
  summary: OperatorAnalyticsSummary;
  statusBreakdown: StatusCount[];
  monthlyAssignments: MonthCount[];
  categoryBreakdown: Array<{
    categoryId: string;
    categoryName: string;
    requestCount: number;
    collectedWeight: number;
  }>;
}

const finiteNumber = (value?: number | null): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

const buildStatusBreakdown = (requests: AnalyticRequest[]): StatusCount[] => {
  const counts = new Map<string, number>();
  for (const request of requests) {
    counts.set(
      request.collectionStatus,
      (counts.get(request.collectionStatus) ?? 0) + 1,
    );
  }

  return COLLECTION_STATUSES.map((status) => ({
    status,
    count: counts.get(status) ?? 0,
  }));
};

const buildPaymentBreakdown = (
  payments: AnalyticPayment[],
): AdminAnalyticsData["paymentBreakdown"] => {
  const counts = new Map<PaymentStatus, { count: number; amount: number }>();

  for (const payment of payments) {
    const current = counts.get(payment.paymentStatus) ?? { count: 0, amount: 0 };
    current.count += 1;
    current.amount += finiteNumber(payment.amount);
    counts.set(payment.paymentStatus, current);
  }

  return PAYMENT_STATUSES.map((status) => ({
    status,
    count: counts.get(status)?.count ?? 0,
    amount: counts.get(status)?.amount ?? 0,
  }));
};

const lastSixMonthKeys = (): string[] => {
  const now = new Date();
  const currentYear = now.getUTCFullYear();
  const currentMonth = now.getUTCMonth();

  return Array.from({ length: 6 }, (_, index) => {
    const date = new Date(
      Date.UTC(currentYear, currentMonth - (5 - index), 1),
    );
    return date.toISOString().slice(0, 7);
  });
};

const buildMonthlyCounts = (
  dates: Array<Date | undefined>,
): MonthCount[] => {
  const keys = lastSixMonthKeys();
  const counts = new Map<string, number>(keys.map((key) => [key, 0]));

  for (const date of dates) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) continue;
    const key = date.toISOString().slice(0, 7);
    if (counts.has(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return keys.map((month) => ({ month, count: counts.get(month) ?? 0 }));
};

const buildMonthlyRevenue = (payments: AnalyticPayment[]): MonthAmount[] => {
  const keys = lastSixMonthKeys();
  const amounts = new Map<string, number>(keys.map((key) => [key, 0]));

  for (const payment of payments) {
    if (payment.paymentStatus !== "SUCCEEDED") continue;
    if (!(payment.createdAt instanceof Date) || Number.isNaN(payment.createdAt.getTime())) continue;
    const key = payment.createdAt.toISOString().slice(0, 7);
    if (amounts.has(key)) {
      amounts.set(key, (amounts.get(key) ?? 0) + finiteNumber(payment.amount));
    }
  }

  return keys.map((month) => ({ month, amount: amounts.get(month) ?? 0 }));
};

const buildMonthlyWasteCollected = (
  requests: AnalyticRequest[],
): MonthAmount[] => {
  const keys = lastSixMonthKeys();
  const amounts = new Map<string, number>(keys.map((key) => [key, 0]));

  for (const request of requests) {
    if (!(request.createdAt instanceof Date) || Number.isNaN(request.createdAt.getTime())) continue;
    const key = request.createdAt.toISOString().slice(0, 7);
    if (!amounts.has(key)) continue;

    const items = Array.isArray(request.items) ? request.items : [];
    for (const item of items) {
      amounts.set(key, (amounts.get(key) ?? 0) + finiteNumber(item?.actualCollectedWeight));
    }
  }

  return keys.map((month) => ({ month, amount: amounts.get(month) ?? 0 }));
};

const collectCategoryIds = (requests: AnalyticRequest[]): Types.ObjectId[] => {
  const ids = new Set<string>();

  for (const request of requests) {
    if (request.wasteCategory) ids.add(String(request.wasteCategory));
    for (const item of request.items ?? []) {
      if (item?.wasteCategory) ids.add(String(item.wasteCategory));
    }
  }

  return [...ids].map((id) => toObjectId(id, "category id"));
};

const buildCategoryAccumulators = (
  requests: AnalyticRequest[],
): Map<string, CategoryAccumulator> => {
  const map = new Map<string, CategoryAccumulator>();

  for (const request of requests) {
    const items =
      Array.isArray(request.items) && request.items.length > 0
        ? request.items
        : [
            {
              wasteCategory: request.wasteCategory,
              actualCollectedWeight: null,
              recyclableQuantity: null,
              nonRecyclableQuantity: null,
            },
          ];

    const seenInRequest = new Set<string>();

    for (const item of items) {
      if (!item?.wasteCategory) continue;
      const categoryId = String(item.wasteCategory);
      seenInRequest.add(categoryId);

      let accumulator = map.get(categoryId);
      if (!accumulator) {
        accumulator = {
          categoryId,
          requestCount: 0,
          collectedWeight: 0,
          recycledQuantity: 0,
          nonRecyclableQuantity: 0,
        };
        map.set(categoryId, accumulator);
      }

      accumulator.collectedWeight += finiteNumber(item.actualCollectedWeight);
      accumulator.recycledQuantity += finiteNumber(item.recyclableQuantity);
      accumulator.nonRecyclableQuantity += finiteNumber(
        item.nonRecyclableQuantity,
      );
    }

    for (const categoryId of seenInRequest) {
      const accumulator = map.get(categoryId);
      if (accumulator) accumulator.requestCount += 1;
    }
  }

  return map;
};

const categoryName = (
  categories: Map<string, CategorySummary>,
  categoryId: string,
): string => categories.get(categoryId)?.name ?? "Unknown category";

const topFive = (accumulators: Map<string, CategoryAccumulator>) =>
  [...accumulators.values()]
    .sort((a, b) => b.requestCount - a.requestCount || a.categoryId.localeCompare(b.categoryId))
    .slice(0, 5);

const countStatus = (
  requests: AnalyticRequest[],
  status: CollectionStatus,
): number => requests.filter((request) => request.collectionStatus === status).length;

export const getAdminAnalytics = async (): Promise<AdminAnalyticsData> => {
  const [rawRequests, rawPayments, totalCustomers, totalOperators, activeCategories] =
    await Promise.all([
      CollectionRequest.find()
        .select("collectionStatus paymentStatus wasteCategory items createdAt")
        .lean(),
      Payment.find().select("paymentStatus amount createdAt").lean(),
      User.countDocuments({ role: "CUSTOMER" }),
      User.countDocuments({ role: "OPERATOR" }),
      WasteCategory.countDocuments({ isActive: true }),
    ]);

  const requests = rawRequests as unknown as AnalyticRequest[];
  const payments = rawPayments as unknown as AnalyticPayment[];
  const categories = await loadCategorySummaries(collectCategoryIds(requests));
  const accumulators = buildCategoryAccumulators(requests);
  const allAccumulators = [...accumulators.values()];

  return {
    summary: {
      totalCustomers,
      totalRequests: requests.length,
      pendingRequests: countStatus(requests, "PENDING"),
      scheduledRequests: countStatus(requests, "SCHEDULED"),
      completedRequests: countStatus(requests, "COMPLETED"),
      collectedRequests: countStatus(requests, "COLLECTED"),
      paidRequests: requests.filter((request) => request.paymentStatus === "PAID").length,
      totalWasteCollected: allAccumulators.reduce(
        (total, accumulator) => total + accumulator.collectedWeight,
        0,
      ),
      totalRecycledWaste: allAccumulators.reduce(
        (total, accumulator) => total + accumulator.recycledQuantity,
        0,
      ),
      totalNonRecyclableWaste: allAccumulators.reduce(
        (total, accumulator) => total + accumulator.nonRecyclableQuantity,
        0,
      ),
      totalRevenue: payments.reduce(
        (total, payment) =>
          payment.paymentStatus === "SUCCEEDED"
            ? total + finiteNumber(payment.amount)
            : total,
        0,
      ),
      totalOperators,
      activeCategories,
    },
    statusBreakdown: buildStatusBreakdown(requests),
    monthlyRequests: buildMonthlyCounts(requests.map((request) => request.createdAt)),
    monthlyRevenue: buildMonthlyRevenue(payments),
    monthlyWasteCollected: buildMonthlyWasteCollected(requests),
    categoryBreakdown: topFive(accumulators).map((accumulator) => ({
      categoryId: accumulator.categoryId,
      categoryName: categoryName(categories, accumulator.categoryId),
      requestCount: accumulator.requestCount,
      collectedWeight: accumulator.collectedWeight,
    })),
    paymentBreakdown: buildPaymentBreakdown(payments),
  };
};

export const getCustomerAnalytics = async (
  customerId: Types.ObjectId,
): Promise<CustomerAnalyticsData> => {
  const [rawRequests, rawPayments] = await Promise.all([
    CollectionRequest.find({ customer: customerId })
      .select("collectionStatus wasteCategory items quantity unit createdAt")
      .lean(),
    Payment.find({ customer: customerId }).select("paymentStatus amount").lean(),
  ]);

  const requests = rawRequests as unknown as AnalyticRequest[];
  const payments = rawPayments as unknown as AnalyticPayment[];
  const categories = await loadCategorySummaries(collectCategoryIds(requests));
  const accumulators = buildCategoryAccumulators(requests);
  const breakdown = [...accumulators.values()];

  return {
    summary: {
      totalRequests: requests.length,
      completedRequests: countStatus(requests, "COMPLETED"),
      pendingRequests: countStatus(requests, "PENDING"),
      totalPaid: payments.reduce(
        (total, payment) =>
          payment.paymentStatus === "SUCCEEDED"
            ? total + finiteNumber(payment.amount)
            : total,
        0,
      ),
      totalRecycled: breakdown.reduce(
        (total, accumulator) => total + accumulator.recycledQuantity,
        0,
      ),
      totalNonRecyclable: breakdown.reduce(
        (total, accumulator) => total + accumulator.nonRecyclableQuantity,
        0,
      ),
    },
    statusBreakdown: buildStatusBreakdown(requests),
    monthlyRequests: buildMonthlyCounts(requests.map((request) => request.createdAt)),
    categoryBreakdown: topFive(accumulators).map((accumulator) => ({
      categoryId: accumulator.categoryId,
      categoryName: categoryName(categories, accumulator.categoryId),
      requestCount: accumulator.requestCount,
      recycledQuantity: accumulator.recycledQuantity,
      nonRecyclableQuantity: accumulator.nonRecyclableQuantity,
    })),
  };
};

export const getOperatorAnalytics = async (
  operatorId: Types.ObjectId,
): Promise<OperatorAnalyticsData> => {
  const rawRequests = await CollectionRequest.find({
    assignedOperator: operatorId,
  })
    .select("collectionStatus wasteCategory items createdAt")
    .lean();

  const requests = rawRequests as unknown as AnalyticRequest[];
  const categories = await loadCategorySummaries(collectCategoryIds(requests));
  const accumulators = buildCategoryAccumulators(requests);

  return {
    summary: {
      totalAssignments: requests.length,
      newAssignments:
        countStatus(requests, "APPROVED") + countStatus(requests, "ASSIGNED"),
      scheduledAssignments: countStatus(requests, "SCHEDULED"),
      completedAssignments: countStatus(requests, "COMPLETED"),
      collectedAssignments: countStatus(requests, "COLLECTED"),
      inProgressAssignments: countStatus(requests, "IN_PROGRESS"),
      totalCollectedWeight: [...accumulators.values()].reduce(
        (total, accumulator) => total + accumulator.collectedWeight,
        0,
      ),
    },
    statusBreakdown: buildStatusBreakdown(requests),
    monthlyAssignments: buildMonthlyCounts(
      requests.map((request) => request.createdAt),
    ),
    categoryBreakdown: topFive(accumulators).map((accumulator) => ({
      categoryId: accumulator.categoryId,
      categoryName: categoryName(categories, accumulator.categoryId),
      requestCount: accumulator.requestCount,
      collectedWeight: accumulator.collectedWeight,
    })),
  };
};
