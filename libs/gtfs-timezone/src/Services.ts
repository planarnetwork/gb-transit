import {CalendarDateRow, CalendarRow} from "@gb-transit/gtfs-schema";
import {fromDay, toDay, weekday, WEEKDAYS} from "./Dates";

/** A service as the feed describes it. */
export interface Service {
  readonly id: string;
  calendar?: CalendarRow;
  readonly exceptions: CalendarDateRow[];
}

/** The days a service runs on, in order. */
export function datesOf({id, calendar, exceptions}: Service): number[] {
  const dates = new Set<number>();

  if (calendar !== undefined) {
    if (!calendar.start_date || !calendar.end_date) {
      throw new Error(`Service ${id} has a calendar without a start_date and an end_date`);
    }

    const end = toDay(calendar.end_date);

    for (let day = toDay(calendar.start_date); day <= end; day++) {
      if (Number(calendar[WEEKDAYS[weekday(day)]]) === 1) {
        dates.add(day);
      }
    }
  }

  for (const exception of exceptions) {
    if (Number(exception.exception_type) === 1) {
      dates.add(toDay(exception.date));
    }
    else {
      dates.delete(toDay(exception.date));
    }
  }

  return [...dates].sort((a, b) => a - b);
}

export interface ServiceRows {
  readonly calendar?: CalendarRow;
  readonly dates: CalendarDateRow[];
}

/** The rows of a service moved a number of days, keeping the way the feed wrote them. */
export function moved({calendar, exceptions}: Service, id: string | number, days: number): ServiceRows {
  const shifted = (date: string) => fromDay(toDay(date) + days);
  const dates = exceptions.map(e => ({...e, service_id: id, date: shifted(e.date)}));

  if (calendar === undefined) {
    return {dates};
  }

  const row = {...calendar, service_id: id};

  WEEKDAYS.forEach((day, i) => row[WEEKDAYS[((i + days) % 7 + 7) % 7]] = calendar[day]);
  row.start_date = shifted(calendar.start_date);
  row.end_date = shifted(calendar.end_date);

  return {calendar: row, dates};
}

/**
 * Rows for a set of days: each weekday set where the service runs on more of them than not, and
 * the days that disagree listed. A service which had no calendar row gets none.
 */
export function rowsFor(service: Service, id: string | number, days: readonly number[]): ServiceRows {
  const exception = (day: number, type: number) => ({service_id: id, date: fromDay(day), exception_type: type});

  if (service.calendar === undefined || days.length === 0) {
    return {dates: days.map(day => exception(day, 1))};
  }

  const running = new Set(days);
  const balance = WEEKDAYS.map(() => 0);
  const start = days[0];
  const end = days[days.length - 1];

  for (let day = start; day <= end; day++) {
    balance[weekday(day)] += running.has(day) ? 1 : -1;
  }

  if (balance.every(b => b <= 0)) {
    return {dates: days.map(day => exception(day, 1))};
  }

  const calendar = {...service.calendar, service_id: id, start_date: fromDay(start), end_date: fromDay(end)};

  WEEKDAYS.forEach((day, i) => calendar[day] = balance[i] > 0 ? 1 : 0);

  const dates: CalendarDateRow[] = [];

  for (let day = start; day <= end; day++) {
    if (running.has(day) !== balance[weekday(day)] > 0) {
      dates.push(exception(day, running.has(day) ? 1 : 2));
    }
  }

  return {calendar, dates};
}
