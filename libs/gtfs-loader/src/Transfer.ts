import type { DateNumber, Transfer } from "./GTFS.js";
import { getDayOfWeek } from "./DateUtil.js";

/**
 * Whether a transfer can be used on a date, by its first and last dates and the days of the week it
 * runs on. The hours of the day it is open are startTime and endTime.
 */
export function isTransferOpen({ startDate, endDate, days }: Transfer, date: DateNumber): boolean {
  return (startDate === undefined || startDate <= date)
    && (endDate === undefined || endDate >= date)
    && (days === undefined || days[getDayOfWeek(date)]);
}
