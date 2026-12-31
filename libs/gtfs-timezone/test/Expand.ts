/**
 * A feed expanded into absolute instants, written without anything from src/ so that it can
 * disagree with it: Temporal for the time zones, its own calendar walk and frequency expansion.
 */
import {Temporal} from "temporal-polyfill";
import {parseDuration} from "@gb-transit/gtfs-schema/scalars";
import {CalendarRow, StopTimeRow} from "@gb-transit/gtfs-schema";
import type {TimezoneFeed} from "../src/index";

const WEEKDAYS = [
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"
] as const;

const plain = (date: string) => Temporal.PlainDate.from(
  `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`
);

export const basic = (date: Temporal.PlainDate) => date.toString().replace(/-/g, "");

export function serviceDates(feed: TimezoneFeed, serviceId: string | number): string[] {
  const dates = new Set<string>();
  const calendar: CalendarRow | undefined =
    feed.calendars.find(c => String(c.service_id) === String(serviceId));

  if (calendar) {
    for (let date = plain(calendar.start_date);
      Temporal.PlainDate.compare(date, plain(calendar.end_date)) <= 0;
      date = date.add({days: 1})) {
      if (Number(calendar[WEEKDAYS[date.dayOfWeek - 1]]) === 1) {
        dates.add(basic(date));
      }
    }
  }

  for (const exception of feed.calendarDates[String(serviceId)] ?? []) {
    if (Number(exception.exception_type) === 1) {
      dates.add(exception.date);
    }
    else {
      dates.delete(exception.date);
    }
  }

  return [...dates].sort();
}

const anchors = new Map<string, number>();

/** Noon minus 12 hours on the date, in the zone, as seconds since the epoch. */
export function anchor(zone: string, date: string): number {
  const key = `${zone} ${date}`;
  let value = anchors.get(key);

  if (value === undefined) {
    value = plain(date).toZonedDateTime({timeZone: zone, plainTime: "12:00"}).epochMilliseconds / 1000 - 43200;
    anchors.set(key, value);
  }

  return value;
}

/** The times of day a trip's first call is offset from, for a frequency trip. */
function departures(feed: TimezoneFeed, tripId: string): number[] | undefined {
  const rows = feed.frequencies.filter(f => f.trip_id === tripId);

  if (rows.length === 0) {
    return undefined;
  }

  return rows.flatMap(row => {
    const starts: number[] = [];

    for (let at = parseDuration(row.start_time); at < parseDuration(row.end_time); at += Number(row.headway_secs)) {
      starts.push(at);
    }

    return starts;
  });
}

export interface Run {
  readonly tripId: string;
  readonly date: string;
  readonly calls: {stop: string; arrival: number; departure: number}[];
}

export function runs(feed: TimezoneFeed, stopTimes: StopTimeRow[], zone: string): Run[] {
  const calls = Map.groupBy(stopTimes, row => row.trip_id);

  return feed.trips.flatMap(trip => {
    const rows = [...calls.get(trip.trip_id) ?? []].sort((a, b) => a.stop_sequence - b.stop_sequence);
    const starts = departures(feed, trip.trip_id);
    const first = rows.length > 0 ? parseDuration(rows[0].arrival_time) : 0;

    return serviceDates(feed, trip.service_id).flatMap(date =>
      (starts ?? [first]).map(start => ({
        tripId: trip.trip_id,
        date,
        calls: rows.map(row => ({
          stop: row.stop_id,
          arrival: anchor(zone, date) + start + parseDuration(row.arrival_time) - first,
          departure: anchor(zone, date) + start + parseDuration(row.departure_time) - first
        }))
      }))
    );
  });
}

/** Every (trip, stop, instant), with ids made for split trips mapped back to the original. */
export function instants(feed: TimezoneFeed, stopTimes: StopTimeRow[], zone: string): string[] {
  return runs(feed, stopTimes, zone)
    .flatMap(run => run.calls.map(call =>
      `${run.tripId.split("~")[0]} ${call.stop} ${call.arrival} ${call.departure}`
    ))
    .sort();
}

/**
 * When the fixed links between a pair of stops are open, as instants, from the dates `first` to
 * `last`: each row's window on each of its dates, joined where they meet.
 */
export function openings(
  transfers: TimezoneFeed["transfers"], zone: string, first: string, last: string
): Map<string, [number, number][]> {
  const found = new Map<string, [number, number][]>();
  const instant = (date: Temporal.PlainDate, seconds: number) => date
    .add({days: Math.floor(seconds / 86400)})
    .toZonedDateTime({
      timeZone: zone,
      plainTime: Temporal.PlainTime.from("00:00").add({seconds: seconds % 86400})
    }).epochMilliseconds / 1000;

  for (const row of transfers) {
    const from = [first, row.start_date?.replace(/-/g, "") ?? first].sort()[1];
    const until = [last, row.end_date?.replace(/-/g, "") ?? last].sort()[0];
    const key = `${row.from_stop_id} ${row.to_stop_id}`;
    const intervals = found.get(key) ?? [];

    for (let date = plain(from); basic(date) <= until; date = date.add({days: 1})) {
      if (Number(row[WEEKDAYS[date.dayOfWeek - 1]] ?? 1) === 1) {
        const opens = instant(date, parseDuration(row.start_time!));
        const closes = instant(date, parseDuration(row.end_time!));

        if (closes > opens) {
          intervals.push([opens, closes]);
        }
      }
    }

    found.set(key, intervals);
  }

  for (const [key, intervals] of found) {
    const joined: [number, number][] = [];

    for (const [opens, closes] of intervals.sort((a, b) => a[0] - b[0])) {
      const previous = joined[joined.length - 1];

      if (previous !== undefined && opens <= previous[1]) {
        previous[1] = Math.max(previous[1], closes);
      }
      else {
        joined.push([opens, closes]);
      }
    }

    found.set(key, joined);
  }

  return found;
}

/** The parts of intervals between two instants. */
export function clip(intervals: [number, number][], from: number, until: number): [number, number][] {
  return intervals
    .map(([opens, closes]): [number, number] => [Math.max(opens, from), Math.min(closes, until)])
    .filter(([opens, closes]) => closes > opens);
}

/** The parts of the first intervals that are in none of the second. */
export function outside(intervals: [number, number][], within: [number, number][]): [number, number][] {
  return intervals.filter(([opens, closes]) => !within.some(([from, until]) => from <= opens && closes <= until));
}

/** The parts of the first intervals that the second do not cover. */
export function lost(intervals: [number, number][], kept: [number, number][]): [number, number][] {
  return intervals.flatMap(([opens, closes]) => {
    const parts: [number, number][] = [];
    let from = opens;

    for (const [start, end] of kept) {
      if (end > from && start < closes) {
        parts.push([from, start]);
        from = end;
      }
    }

    parts.push([from, closes]);

    return parts.filter(([start, end]) => end > start);
  });
}

/** Whether the clocks of a zone had already shown, before this instant, what they show at it. */
export function isRepeated(instant: number, zone: string): boolean {
  const first = Temporal.Instant.fromEpochMilliseconds(instant * 1000)
    .toZonedDateTimeISO(zone)
    .toPlainDateTime()
    .toZonedDateTime(zone, {disambiguation: "earlier"});

  return first.epochMilliseconds < instant * 1000;
}
