import type { Types } from "mongoose";
import {
  CollectionRequest,
  Payment,
  ServiceArea,
  User,
  WasteCategory,
  COLLECTION_STATUSES,
  PAYMENT_STATUSES,
  type CollectionStatus,
} from "../../models/index.js";
import { toObjectId } from "../../utils/validation.js";
import { loadCategorySummaries, type CategorySummary } from "../collection-requests/collectionRequest.service.js";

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

export interface AreaWasteStats {
  areaId: string | null;
  areaName: string;
  requestCount: number;
  collectedWeight: number;
  recycledQuantity: number;
  nonRecyclableQuantity: number;
}

export interface RecyclingCenterStats {
  centerName: string;
  processedItems: number;
  recycledQuantity: number;
  nonRecyclableQuantity: number;
  totalProcessedQuantity: number;
  lastProcessedAt: Date | null;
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
  areaBreakdown: AreaWasteStats[];
  recyclingCenterPerformance: RecyclingCenterStats[];
}

export interface CustomerAnalyticsSummary {
  totalRequests: number;
  completedRequests: number;
  // Initial request statuses: REQUESTED (new requests) and legacy PENDING.
  pendingRequests: number;
  scheduledRequests: number;
  totalWasteCollected: number;
  totalPaid: number;
  totalRecycled: number;
  totalNonRecyclable: number;
}

export interface CustomerAnalyticsData {
  summary: CustomerAnalyticsSummary;
  statusBreakdown: StatusCount[];
  monthlyRequests: MonthCount[];
  monthlyWasteCollected: MonthAmount[];
  monthlyRevenue: MonthAmount[];
  categoryBreakdown: Array<{
    categoryId: string;
    categoryName: string;
    requestCount: number;
    recycledQuantity: number;
    nonRecyclableQuantity: number;
  }>;
  areaBreakdown: AreaWasteStats[];
  recyclingCenterPerformance: RecyclingCenterStats[];
}

export interface OperatorAnalyticsSummary {
  totalAssignments: number;
  // Assigned but not yet scheduled: APPROVED/ASSIGNED.
  newAssignments: number;
  scheduledAssignments: number;
  completedAssignments: number;
  collectedAssignments: number;
  awaitingPaymentAssignments: number;
  paidAssignments: number;
  inProgressAssignments: number;
  totalCollectedWeight: number;
}

export interface OperatorAnalyticsData {
  summary: OperatorAnalyticsSummary;
  statusBreakdown: StatusCount[];
  monthlyAssignments: MonthCount[];
  monthlyWasteCollected: MonthAmount[];
  categoryBreakdown: Array<{
    categoryId: string;
    categoryName: string;
    requestCount: number;
    collectedWeight: number;
  }>;
  areaBreakdown: AreaWasteStats[];
  recyclingCenterPerformance: RecyclingCenterStats[];
}

const lastSixMonthKeys = (): string[] => {
  const now = new Date();
  const currentYear = now.getUTCFullYear();
  const currentMonth = now.getUTCMonth();

  return Array.from({ length: 6 }, (_, index) => {
    const date = new Date(Date.UTC(currentYear, currentMonth - (5 - index), 1));
    return date.toISOString().slice(0, 7);
  });
};

const sixMonthWindowStart = (): Date => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1));
};

/**
 * Shared aggregation stage: normalize every request into its per-category items
 * (falling back to the legacy single `wasteCategory` field when `items` is empty).
 */
const normalizeItemsStage = {
  $project: {
    createdAt: 1,
    collectedAt: 1,
    collectionStatus: 1,
    serviceArea: 1,
    // Stable per-request key used for distinct request counts after `$unwind`.
    requestKey: { $toString: "$_id" },
    normItems: {
      $cond: [
        { $gt: [{ $size: { $ifNull: ["$items", []] } }, 0] },
        "$items",
        [
          {
            wasteCategory: "$wasteCategory",
            actualCollectedWeight: null,
            recyclableQuantity: null,
            nonRecyclableQuantity: null,
            processingStatus: "NOT_PROCESSED",
            processedAt: null,
            recyclingCenterName: null,
          },
        ],
      ],
    },
  },
} as const;

const categoryFacetStage = (windowStart: Date) => ({
  $facet: {
    byCategory: [
      {
        $group: {
          _id: { $toString: "$normItems.wasteCategory" },
          requestIds: { $addToSet: "$requestKey" },
          collectedWeight: { $sum: { $ifNull: ["$normItems.actualCollectedWeight", 0] } },
          recycledQuantity: { $sum: { $ifNull: ["$normItems.recyclableQuantity", 0] } },
          nonRecyclableQuantity: { $sum: { $ifNull: ["$normItems.nonRecyclableQuantity", 0] } },
        },
      },
      {
        $project: {
          requestCount: { $size: "$requestIds" },
          collectedWeight: 1,
          recycledQuantity: 1,
          nonRecyclableQuantity: 1,
        },
      },
    ],
    monthlyWaste: [
      // Monthly collected weight is grouped by the actual collection date when
      // recorded, falling back to request creation date.
      {
        $group: {
          _id: {
            $dateToString: {
              format: "%Y-%m",
              date: { $ifNull: ["$collectedAt", "$createdAt"] },
              timezone: "UTC",
            },
          },
          amount: { $sum: { $ifNull: ["$normItems.actualCollectedWeight", 0] } },
        },
      },
      { $match: { _id: { $gte: windowStart.toISOString().slice(0, 7) } } },
    ],
    byArea: [
      {
        $group: {
          _id: "$serviceArea",
          requestIds: { $addToSet: "$requestKey" },
          collectedWeight: { $sum: { $ifNull: ["$normItems.actualCollectedWeight", 0] } },
          recycledQuantity: { $sum: { $ifNull: ["$normItems.recyclableQuantity", 0] } },
          nonRecyclableQuantity: { $sum: { $ifNull: ["$normItems.nonRecyclableQuantity", 0] } },
        },
      },
      {
        $project: {
          requestCount: { $size: "$requestIds" },
          collectedWeight: 1,
          recycledQuantity: 1,
          nonRecyclableQuantity: 1,
        },
      },
    ],
    byCenter: [
      { $match: { "normItems.recyclingCenterName": { $type: "string", $ne: "" } } },
      {
        $group: {
          _id: "$normItems.recyclingCenterName",
          processedItems: { $sum: 1 },
          recycledQuantity: { $sum: { $ifNull: ["$normItems.recyclableQuantity", 0] } },
          nonRecyclableQuantity: { $sum: { $ifNull: ["$normItems.nonRecyclableQuantity", 0] } },
          lastProcessedAt: { $max: "$normItems.processedAt" },
        },
      },
    ],
  },
});

type CategoryRow = {
  _id: string;
  requestCount: number;
  collectedWeight: number;
  recycledQuantity: number;
  nonRecyclableQuantity: number;
};
type AreaRow = {
  _id: string | null;
  requestCount: number;
  collectedWeight: number;
  recycledQuantity: number;
  nonRecyclableQuantity: number;
};
type CenterRow = {
  _id: string;
  processedItems: number;
  recycledQuantity: number;
  nonRecyclableQuantity: number;
  lastProcessedAt: Date | null;
};
type ItemFacetResult = {
  byCategory: CategoryRow[];
  monthlyWaste: Array<{ _id: string; amount: number }>;
  byArea: AreaRow[];
  byCenter: CenterRow[];
};

const finite = (value: unknown): number => {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? num : 0;
};

const mapAreaRows = async (rows: AreaRow[]): Promise<AreaWasteStats[]> => {
  // `$group: { _id: "$serviceArea" }` yields ObjectIds for assigned areas and
  // null (or a missing key) for unassigned ones. Normalize every non-null id
  // to a string so both ObjectId instances and stringified ids resolve.
  const areaIdOf = (value: unknown): string | null => {
    if (value === null || value === undefined) return null;
    const text = typeof value === "string" ? value : String(value);
    return /^[0-9a-fA-F]{24}$/.test(text) ? text : null;
  };
  const areaIds = Array.from(
    new Set(
      rows
        .map((row) => areaIdOf(row._id))
        .filter((id): id is string => id !== null),
    ),
  );

  const areas = areaIds.length
    ? await ServiceArea.find({ _id: { $in: areaIds.map((id) => toObjectId(id, "area id")) } })
        .select("name")
        .lean<Array<{ _id: Types.ObjectId; name: string }>>()
    : [];
  const names = new Map(areas.map((area) => [String(area._id), area.name]));

  return rows
    .map((row) => {
      const areaId = areaIdOf(row._id);
      return {
        areaId,
        areaName: areaId ? names.get(areaId) ?? "Unknown area" : "Unassigned area",
        requestCount: finite(row.requestCount),
        collectedWeight: finite(row.collectedWeight),
        recycledQuantity: finite(row.recycledQuantity),
        nonRecyclableQuantity: finite(row.nonRecyclableQuantity),
      };
    })
    .sort(
      (a, b) =>
        b.collectedWeight - a.collectedWeight ||
        b.requestCount - a.requestCount ||
        a.areaName.localeCompare(b.areaName),
    );
};

const mapCenterRows = (rows: CenterRow[]): RecyclingCenterStats[] =>
  rows
    .map((row) => {
      const recycled = finite(row.recycledQuantity);
      const nonRecyclable = finite(row.nonRecyclableQuantity);
      return {
        centerName: row._id,
        processedItems: finite(row.processedItems),
        recycledQuantity: recycled,
        nonRecyclableQuantity: nonRecyclable,
        totalProcessedQuantity: recycled + nonRecyclable,
        lastProcessedAt: row.lastProcessedAt ?? null,
      };
    })
    .sort(
      (a, b) =>
        b.totalProcessedQuantity - a.totalProcessedQuantity ||
        a.centerName.localeCompare(b.centerName),
    );

const categoryName = (
  categories: Map<string, CategorySummary>,
  categoryId: string,
): string => categories.get(categoryId)?.name ?? "Unknown category";

export const getAdminAnalytics = async (): Promise<AdminAnalyticsData> => {
  const keys = lastSixMonthKeys();
  const windowStart = sixMonthWindowStart();

  const [
    statusRows,
    monthlyRequestRows,
    itemFacet,
    paymentFacet,
    totalCustomers,
    totalOperators,
    activeCategories,
    paidRequests,
  ] = await Promise.all([
    CollectionRequest.aggregate<{ _id: string; count: number }>([
      { $group: { _id: "$collectionStatus", count: { $sum: 1 } } },
    ]),
    CollectionRequest.aggregate<{ _id: string; count: number }>([
      { $match: { createdAt: { $gte: windowStart } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$createdAt", timezone: "UTC" } },
          count: { $sum: 1 },
        },
      },
    ]),
    CollectionRequest.aggregate<ItemFacetResult>([
      normalizeItemsStage,
      { $unwind: "$normItems" },
      { $match: { "normItems.wasteCategory": { $ne: null } } },
      categoryFacetStage(windowStart),
    ]),
    Payment.aggregate<{
      byStatus: Array<{ _id: string; count: number; amount: number }>;
      revenue: Array<{ _id: string; amount: number }>;
    }>([
      {
        $facet: {
          byStatus: [
            { $group: { _id: "$paymentStatus", count: { $sum: 1 }, amount: { $sum: "$amount" } } },
          ],
          revenue: [
            { $match: { paymentStatus: "SUCCEEDED" } },
            {
              $group: {
                _id: { $dateToString: { format: "%Y-%m", date: "$createdAt", timezone: "UTC" } },
                amount: { $sum: "$amount" },
              },
            },
          ],
        },
      },
    ]),
    User.countDocuments({ role: "CUSTOMER" }),
    User.countDocuments({ role: "OPERATOR" }),
    WasteCategory.countDocuments({ isActive: true }),
    CollectionRequest.countDocuments({ paymentStatus: "PAID" }),
  ]);

  const statusCounts = new Map(statusRows.map((row) => [row._id, row.count]));
  const statusCountOf = (status: CollectionStatus): number => statusCounts.get(status) ?? 0;

  const facet = itemFacet[0] ?? { byCategory: [], monthlyWaste: [], byArea: [], byCenter: [] };
  const categoriesByRequest = facet.byCategory
    .slice()
    .sort((a, b) => b.requestCount - a.requestCount || a._id.localeCompare(b._id));
  const totalWasteCollected = categoriesByRequest.reduce((sum, c) => sum + c.collectedWeight, 0);
  const totalRecycledWaste = categoriesByRequest.reduce((sum, c) => sum + c.recycledQuantity, 0);
  const totalNonRecyclableWaste = categoriesByRequest.reduce(
    (sum, c) => sum + c.nonRecyclableQuantity,
    0,
  );

  const topCategories = categoriesByRequest
    .slice(0, 5)
    .filter((row) => /^[0-9a-fA-F]{24}$/.test(row._id));
  const categories = await loadCategorySummaries(
    topCategories.map((row) => toObjectId(row._id, "category id")),
  );

  const requestCountMap = new Map(monthlyRequestRows.map((r) => [r._id, r.count]));
  const monthlyWasteMap = new Map(facet.monthlyWaste.map((r) => [r._id, r.amount]));
  const revenueMap = new Map((paymentFacet[0]?.revenue ?? []).map((r) => [r._id, r.amount]));
  const paymentStatusMap = new Map(
    (paymentFacet[0]?.byStatus ?? []).map((r) => [r._id, { count: r.count, amount: r.amount }]),
  );
  const totalRevenue = (paymentFacet[0]?.byStatus ?? []).reduce(
    (sum, row) => (row._id === "SUCCEEDED" ? sum + row.amount : sum),
    0,
  );

  const [areaBreakdown, recyclingCenterPerformance] = await Promise.all([
    mapAreaRows(facet.byArea),
    Promise.resolve(mapCenterRows(facet.byCenter)),
  ]);

  return {
    summary: {
      totalCustomers,
      totalRequests: statusRows.reduce((sum, row) => sum + row.count, 0),
      pendingRequests: statusCountOf("PENDING") + statusCountOf("REQUESTED"),
      scheduledRequests: statusCountOf("SCHEDULED"),
      completedRequests: statusCountOf("COMPLETED"),
      collectedRequests: statusCountOf("COLLECTED"),
      paidRequests,
      totalWasteCollected,
      totalRecycledWaste,
      totalNonRecyclableWaste,
      totalRevenue,
      totalOperators,
      activeCategories,
    },
    statusBreakdown: COLLECTION_STATUSES.map((status) => ({
      status,
      count: statusCountOf(status),
    })),
    monthlyRequests: keys.map((month) => ({ month, count: requestCountMap.get(month) ?? 0 })),
    monthlyRevenue: keys.map((month) => ({ month, amount: revenueMap.get(month) ?? 0 })),
    monthlyWasteCollected: keys.map((month) => ({ month, amount: monthlyWasteMap.get(month) ?? 0 })),
    categoryBreakdown: topCategories.map((row) => ({
      categoryId: row._id,
      categoryName: categoryName(categories, row._id),
      requestCount: row.requestCount,
      collectedWeight: row.collectedWeight,
    })),
    paymentBreakdown: PAYMENT_STATUSES.map((status) => ({
      status,
      count: paymentStatusMap.get(status)?.count ?? 0,
      amount: paymentStatusMap.get(status)?.amount ?? 0,
    })),
    areaBreakdown,
    recyclingCenterPerformance,
  };
};

/**
 * Shared aggregation for a single customer (own requests) or operator (assigned
 * requests). All totals come from MongoDB aggregation pipelines over real records.
 */
const getScopedAnalytics = async (match: Record<string, unknown>, windowStart: Date) => {
  const [statusRows, monthlyRequestRows, itemFacet] = await Promise.all([
    CollectionRequest.aggregate<{ _id: string; count: number }>([
      { $match: match },
      { $group: { _id: "$collectionStatus", count: { $sum: 1 } } },
    ]),
    CollectionRequest.aggregate<{ _id: string; count: number }>([
      { $match: { ...match, createdAt: { $gte: windowStart } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$createdAt", timezone: "UTC" } },
          count: { $sum: 1 },
        },
      },
    ]),
    CollectionRequest.aggregate<ItemFacetResult>([
      { $match: match },
      normalizeItemsStage,
      { $unwind: "$normItems" },
      { $match: { "normItems.wasteCategory": { $ne: null } } },
      categoryFacetStage(windowStart),
    ]),
  ]);

  return {
    statusCounts: new Map(statusRows.map((row) => [row._id, row.count])),
    totalRequests: statusRows.reduce((sum, row) => sum + row.count, 0),
    monthlyRequestMap: new Map(monthlyRequestRows.map((r) => [r._id, r.count])),
    facet: itemFacet[0] ?? { byCategory: [], monthlyWaste: [], byArea: [], byCenter: [] },
  };
};

const statusCountOf = (counts: Map<string, number>, status: CollectionStatus): number =>
  counts.get(status) ?? 0;

const topCategoriesFrom = async (rows: CategoryRow[]) => {
  const sorted = rows
    .slice()
    .sort((a, b) => b.requestCount - a.requestCount || a._id.localeCompare(b._id));
  const top = sorted.slice(0, 5).filter((row) => /^[0-9a-fA-F]{24}$/.test(row._id));
  const categories = await loadCategorySummaries(
    top.map((row) => toObjectId(row._id, "category id")),
  );
  return { sorted, top, categories };
};

export const getCustomerAnalytics = async (
  customerId: Types.ObjectId,
): Promise<CustomerAnalyticsData> => {
  const keys = lastSixMonthKeys();
  const windowStart = sixMonthWindowStart();
  const [scoped, paymentRows] = await Promise.all([
    getScopedAnalytics({ customer: customerId }, windowStart),
    Payment.aggregate<{ _id: string; amount: number }>([
      { $match: { customer: customerId, paymentStatus: "SUCCEEDED" } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$createdAt", timezone: "UTC" } },
          amount: { $sum: "$amount" },
        },
      },
    ]),
  ]);

  const { sorted, top, categories } = await topCategoriesFrom(scoped.facet.byCategory);
  const totalWasteCollected = sorted.reduce((sum, row) => sum + row.collectedWeight, 0);
  const totalRecycled = sorted.reduce((sum, row) => sum + row.recycledQuantity, 0);
  const totalNonRecyclable = sorted.reduce((sum, row) => sum + row.nonRecyclableQuantity, 0);
  const monthlyWasteMap = new Map(scoped.facet.monthlyWaste.map((r) => [r._id, r.amount]));
  const revenueMap = new Map(paymentRows.map((r) => [r._id, r.amount]));
  const totalPaid = paymentRows.reduce((sum, row) => sum + finite(row.amount), 0);

  const [areaBreakdown, recyclingCenterPerformance] = await Promise.all([
    mapAreaRows(scoped.facet.byArea),
    Promise.resolve(mapCenterRows(scoped.facet.byCenter)),
  ]);

  return {
    summary: {
      totalRequests: scoped.totalRequests,
      completedRequests: statusCountOf(scoped.statusCounts, "COMPLETED"),
      pendingRequests:
        statusCountOf(scoped.statusCounts, "PENDING") + statusCountOf(scoped.statusCounts, "REQUESTED"),
      scheduledRequests: statusCountOf(scoped.statusCounts, "SCHEDULED"),
      totalWasteCollected,
      totalPaid,
      totalRecycled,
      totalNonRecyclable,
    },
    statusBreakdown: COLLECTION_STATUSES.map((status) => ({
      status,
      count: statusCountOf(scoped.statusCounts, status),
    })),
    monthlyRequests: keys.map((month) => ({
      month,
      count: scoped.monthlyRequestMap.get(month) ?? 0,
    })),
    monthlyWasteCollected: keys.map((month) => ({
      month,
      amount: monthlyWasteMap.get(month) ?? 0,
    })),
    monthlyRevenue: keys.map((month) => ({ month, amount: revenueMap.get(month) ?? 0 })),
    categoryBreakdown: top.map((row) => ({
      categoryId: row._id,
      categoryName: categoryName(categories, row._id),
      requestCount: row.requestCount,
      recycledQuantity: row.recycledQuantity,
      nonRecyclableQuantity: row.nonRecyclableQuantity,
    })),
    areaBreakdown,
    recyclingCenterPerformance,
  };
};

export const getOperatorAnalytics = async (
  operatorId: Types.ObjectId,
): Promise<OperatorAnalyticsData> => {
  const keys = lastSixMonthKeys();
  const windowStart = sixMonthWindowStart();
  const scoped = await getScopedAnalytics({ assignedOperator: operatorId }, windowStart);
  const { sorted, top, categories } = await topCategoriesFrom(scoped.facet.byCategory);
  const monthlyWasteMap = new Map(scoped.facet.monthlyWaste.map((r) => [r._id, r.amount]));

  const [areaBreakdown, recyclingCenterPerformance] = await Promise.all([
    mapAreaRows(scoped.facet.byArea),
    Promise.resolve(mapCenterRows(scoped.facet.byCenter)),
  ]);

  return {
    summary: {
      totalAssignments: scoped.totalRequests,
      newAssignments:
        statusCountOf(scoped.statusCounts, "APPROVED") +
        statusCountOf(scoped.statusCounts, "ASSIGNED"),
      scheduledAssignments: statusCountOf(scoped.statusCounts, "SCHEDULED"),
      completedAssignments: statusCountOf(scoped.statusCounts, "COMPLETED"),
      collectedAssignments: statusCountOf(scoped.statusCounts, "COLLECTED"),
      awaitingPaymentAssignments: statusCountOf(scoped.statusCounts, "AWAITING_PAYMENT"),
      paidAssignments: statusCountOf(scoped.statusCounts, "PAID"),
      inProgressAssignments: statusCountOf(scoped.statusCounts, "IN_PROGRESS"),
      totalCollectedWeight: sorted.reduce((sum, row) => sum + row.collectedWeight, 0),
    },
    statusBreakdown: COLLECTION_STATUSES.map((status) => ({
      status,
      count: statusCountOf(scoped.statusCounts, status),
    })),
    monthlyAssignments: keys.map((month) => ({
      month,
      count: scoped.monthlyRequestMap.get(month) ?? 0,
    })),
    monthlyWasteCollected: keys.map((month) => ({
      month,
      amount: monthlyWasteMap.get(month) ?? 0,
    })),
    categoryBreakdown: top.map((row) => ({
      categoryId: row._id,
      categoryName: categoryName(categories, row._id),
      requestCount: row.requestCount,
      collectedWeight: row.collectedWeight,
    })),
    areaBreakdown,
    recyclingCenterPerformance,
  };
};
