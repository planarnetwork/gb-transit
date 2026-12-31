export const MILLISECONDS_PER_DAY = 86400000;

/**
 * Days from 1 January 1970 to a date written `YYYYMMDD`, or `YYYY-MM-DD` as the fixed link
 * columns of transfers.txt write it.
 */
export function toDay(date: string): number {
  const match = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(date);

  if (match === null) {
    throw new Error(`Unable to read the date "${date}"`);
  }

  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / MILLISECONDS_PER_DAY;
}

export function fromDay(day: number, separator = ""): string {
  const date = new Date(day * MILLISECONDS_PER_DAY).toISOString();

  return date.slice(0, 4) + separator + date.slice(5, 7) + separator + date.slice(8, 10);
}

/** 0 for Monday, which is the order the columns of calendar.txt are in. */
export function weekday(day: number): number {
  return ((day + 3) % 7 + 7) % 7;
}

export const WEEKDAYS = [
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"
] as const;

/** `H:MM:SS`, with hours past 24 allowed. */
export function formatTime(seconds: number): string {
  const pad = (n: number) => String(n).padStart(2, "0");

  return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
}
