import { z } from "zod";

// Analytics endpoints do not accept client-supplied filters; all data is
// derived from the authenticated user and stored MongoDB records.
export const analyticsQuerySchema = z.object({}).strict();

export type AnalyticsQuery = z.infer<typeof analyticsQuerySchema>;
