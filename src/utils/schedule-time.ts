import { ApiError } from "./api-error.js";

export const BD_TIME_ZONE = "Asia/Dhaka";

export const zonedDateTimeToUtc = (args: { year: number; month: number; day: number; hour: number; minute: number; timeZone?: string; }): Date => {
  const timeZone = args.timeZone ?? BD_TIME_ZONE;
  const utcGuess = new Date(Date.UTC(args.year, args.month - 1, args.day, args.hour, args.minute, 0, 0));
  const dtf = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const parts = dtf.formatToParts(utcGuess);
  const get = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value ?? "0");
  const asUtcMs = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  const offsetMs = asUtcMs - utcGuess.getTime();
  return new Date(utcGuess.getTime() - offsetMs);
};

export const parseHHmm = (value: string): { hour: number; minute: number } | null => {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value ?? "").trim());
  if (!m) return null;
  return { hour: Number(m[1]), minute: Number(m[2]) };
};

export const getDatePartsInTimeZone = (date: Date, timeZone = BD_TIME_ZONE): { year: number; month: number; day: number } => {
  const dtf = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const parts = dtf.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return { year: get("year"), month: get("month"), day: get("day") };
};

export const resolveScheduledInstant = (scheduledDate: Date | null | undefined, scheduledTime: string | null | undefined, timeZone = BD_TIME_ZONE): Date | null => {
  if (!scheduledDate || !(scheduledDate instanceof Date) || Number.isNaN(scheduledDate.getTime())) return null;
  const hm = parseHHmm(String(scheduledTime ?? ""));
  if (!hm) return null;
  const { year, month, day } = getDatePartsInTimeZone(scheduledDate, timeZone);
  return zonedDateTimeToUtc({ year, month, day, hour: hm.hour, minute: hm.minute, timeZone });
};

export const formatScheduleForMessage = (scheduledDate: Date, scheduledTime: string, timeZone = BD_TIME_ZONE): string => {
  const dateLabel = new Intl.DateTimeFormat("en-GB", { timeZone, day: "2-digit", month: "short", year: "numeric" }).format(scheduledDate);
  const timeLabel = String(scheduledTime ?? "").trim();
  return `${dateLabel} ${timeLabel} (Bangladesh time)`;
};

export const assertNotBeforeScheduled = (args: { scheduledDate: Date | null | undefined; scheduledTime: string | null | undefined; now?: Date; actionLabel: string; requireSchedule?: boolean; }): void => {
  const instant = resolveScheduledInstant(args.scheduledDate, args.scheduledTime);
  if (!instant) {
    if (args.requireSchedule) {
      throw new ApiError(409, `${args.actionLabel} requires a confirmed pickup schedule.`);
    }
    return; // no authoritative/valid schedule -> do not block legacy/malformed records
  }
  const now = args.now ?? new Date();
  if (now.getTime() < instant.getTime()) {
    const when = formatScheduleForMessage(args.scheduledDate as Date, String(args.scheduledTime ?? ""));
    throw new ApiError(403, `${args.actionLabel} is not available before the scheduled time (${when}).`);
  }
};

export const assertNotPastScheduled = (args: { scheduledDate: Date | null | undefined; scheduledTime: string | null | undefined; now?: Date; actionLabel: string; }): void => {
  const instant = resolveScheduledInstant(args.scheduledDate, args.scheduledTime);
  if (!instant) return;
  const now = args.now ?? new Date();
  if (now.getTime() > instant.getTime()) {
    const when = formatScheduleForMessage(args.scheduledDate as Date, String(args.scheduledTime ?? ""));
    throw new ApiError(400, `${args.actionLabel} cannot be set in the past (${when}).`);
  }
};

export const isFutureScheduled = (scheduledDate: Date | null | undefined, scheduledTime: string | null | undefined, now = new Date()): boolean => {
  const instant = resolveScheduledInstant(scheduledDate, scheduledTime);
  if (!instant) return false;
  return now.getTime() < instant.getTime();
};
