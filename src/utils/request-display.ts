import type { Types } from "mongoose";

// User-facing request number shown in the dashboards. Kept in one place so
// notifications and lists use the same short identifier.
export const formatRequestNumber = (
  requestId: Types.ObjectId | string,
): string => `#${String(requestId).slice(-8).toUpperCase()}`;
