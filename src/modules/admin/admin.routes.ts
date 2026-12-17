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
        assignedRequests: number;
        inProgressRequests: number;
        collectedRequests: number;
        paidRequests: number;
      }>([
        {
          $group: {
            _id: null,
            totalCollectionRequests: { $sum: 1 },
            pendingRequests: { $sum: { $cond: [{ $eq: ["$collectionStatus", "PENDING"] }, 1, 0] } },
            assignedRequests: { $sum: { $cond: [{ $eq: ["$collectionStatus", "ASSIGNED"] }, 1, 0] } },
            inProgressRequests: { $sum: { $cond: [{ $eq: ["$collectionStatus", "IN_PROGRESS"] }, 1, 0] } },
            collectedRequests: { $sum: { $cond: [{ $eq: ["$collectionStatus", "COLLECTED"] }, 1, 0] } },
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
      assignedRequests: 0,
      inProgressRequests: 0,
      collectedRequests: 0,
      paidRequests: 0,
    };

    res.json({
      success: true,
      message: "Dashboard statistics retrieved successfully",
      data: {
        totalCollectionRequests: counts.totalCollectionRequests,
        pendingRequests: counts.pendingRequests,
        assignedRequests: counts.assignedRequests,
        inProgressRequests: counts.inProgressRequests,
        collectedRequests: counts.collectedRequests,
        paidRequests: counts.paidRequests,
        paidPayments,
        totalOperators,
        activeWasteCategories,
      },
    });
  }),
);

export { adminDashboardRouter };
