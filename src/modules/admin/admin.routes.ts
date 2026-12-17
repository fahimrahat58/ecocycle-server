import { Router } from "express";
import { authenticate } from "../../middlewares/auth.middleware.js";
import { authorize } from "../../middlewares/role.middleware.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { CollectionRequest, Payment, User, WasteCategory } from "../../models/index.js";

const adminDashboardRouter = Router();
adminDashboardRouter.use(authenticate, authorize("ADMIN"));

adminDashboardRouter.get(
  "/stats",
  asyncHandler(async (_req, res) => {
    const [requestAgg, totalOperators, activeWasteCategories, paidPayments] = await Promise.all([
      CollectionRequest.aggregate<{
        _id: null;
        totalCollectionRequests: number;
        pendingRequests: number;
        requestedRequests: number;
        approvedRequests: number;
        assignedRequests: number;
        inProgressRequests: number;
        collectedRequests: number;
        completedRequests: number;
        cancelledRequests: number;
        rejectedRequests: number;
        paidRequests: number;
      }>([
        {
          $group: {
            _id: null,
            totalCollectionRequests: { $sum: 1 },
            pendingRequests: { $sum: { $cond: [{ $eq: ["$collectionStatus", "PENDING"] }, 1, 0] } },
            requestedRequests: { $sum: { $cond: [{ $eq: ["$collectionStatus", "REQUESTED"] }, 1, 0] } },
            approvedRequests: { $sum: { $cond: [{ $eq: ["$collectionStatus", "APPROVED"] }, 1, 0] } },
            assignedRequests: { $sum: { $cond: [{ $eq: ["$collectionStatus", "ASSIGNED"] }, 1, 0] } },
            inProgressRequests: { $sum: { $cond: [{ $eq: ["$collectionStatus", "IN_PROGRESS"] }, 1, 0] } },
            collectedRequests: { $sum: { $cond: [{ $eq: ["$collectionStatus", "COLLECTED"] }, 1, 0] } },
            completedRequests: { $sum: { $cond: [{ $eq: ["$collectionStatus", "COMPLETED"] }, 1, 0] } },
            cancelledRequests: { $sum: { $cond: [{ $eq: ["$collectionStatus", "CANCELLED"] }, 1, 0] } },
            rejectedRequests: { $sum: { $cond: [{ $eq: ["$collectionStatus", "REJECTED"] }, 1, 0] } },
            // Request paymentStatus is synced by existing payment workflows/webhooks.
            paidRequests: { $sum: { $cond: [{ $eq: ["$paymentStatus", "PAID"] }, 1, 0] } },
          },
        },
      ]),
      User.countDocuments({ role: "OPERATOR" }),
      WasteCategory.countDocuments({ isActive: true }),
      // Authoritative successful payments from Payment records.
      Payment.countDocuments({ paymentStatus: "SUCCEEDED" }),
    ]);

    const counts = requestAgg[0] ?? {
      totalCollectionRequests: 0,
      pendingRequests: 0,
      requestedRequests: 0,
      approvedRequests: 0,
      assignedRequests: 0,
      inProgressRequests: 0,
      collectedRequests: 0,
      completedRequests: 0,
      cancelledRequests: 0,
      rejectedRequests: 0,
      paidRequests: 0,
    };

    res.json({
      success: true,
      message: "Dashboard statistics retrieved successfully",
      data: {
        totalCollectionRequests: counts.totalCollectionRequests,
        pendingRequests: counts.pendingRequests,
        requestedRequests: counts.requestedRequests,
        approvedRequests: counts.approvedRequests,
        assignedRequests: counts.assignedRequests,
        inProgressRequests: counts.inProgressRequests,
        collectedRequests: counts.collectedRequests,
        completedRequests: counts.completedRequests,
        cancelledRequests: counts.cancelledRequests,
        rejectedRequests: counts.rejectedRequests,
        paidRequests: counts.paidRequests,
        paidPayments,
        totalOperators,
        activeWasteCategories,
      },
    });
  }),
);

export { adminDashboardRouter };
