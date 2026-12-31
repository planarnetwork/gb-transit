import {CalendarRow, StopTimeRow, TripRow} from "@gb-transit/gtfs-schema";
import {convertTimezone, TimezoneFeed, TripTimes} from "../src/index";

export function agency(zone: string, id = "A"): TimezoneFeed["agencies"][number] {
  return {
    agency_id: id, agency_name: id, agency_url: "https://example.com", agency_timezone: zone,
    agency_lang: "en", agency_phone: "", agency_fare_url: null
  };
}

export function calendar(
  id: string, start: string, end: string, days = "1111111"
): CalendarRow {
  const [monday, tuesday, wednesday, thursday, friday, saturday, sunday] =
    [...days].map(d => Number(d) as 0 | 1);

  return {
    service_id: id, monday, tuesday, wednesday, thursday, friday, saturday, sunday,
    start_date: start, end_date: end
  };
}

export function trip(id: string, service: string, extra: Partial<TripRow> = {}): TripRow {
  return {
    route_id: "R", service_id: service, trip_id: id, trip_headsign: "", trip_short_name: "",
    direction_id: 0, wheelchair_accessible: 0, bikes_allowed: 0, ...extra
  };
}

export function calls(tripId: string, ...times: string[]): StopTimeRow[] {
  return times.map((time, i) => ({
    trip_id: tripId, arrival_time: time, departure_time: time, stop_id: `S${i}`, stop_sequence: i,
    stop_headsign: null, pickup_type: 0, drop_off_type: 0, shape_dist_traveled: null, timepoint: 1
  }));
}

export function feed(zone: string, parts: Partial<TimezoneFeed> = {}): TimezoneFeed {
  return {
    agencies: [agency(zone)], stops: [], trips: [], calendars: [], calendarDates: {},
    frequencies: [], transfers: [], feedInfo: [], ...parts
  };
}

export function convert(
  input: TimezoneFeed, stopTimes: StopTimeRow[], timezone: string, since?: string
) {
  const tripTimes = new TripTimes();

  stopTimes.forEach(row => tripTimes.add(row));

  const result = convertTimezone(input, {timezone, tripTimes, since});
  const output: StopTimeRow[] = [];
  const writer = result.stopTimes(row => output.push({...row}));

  stopTimes.forEach(row => writer.row({...row}));
  writer.end();

  return {...result, stopTimes: output};
}
