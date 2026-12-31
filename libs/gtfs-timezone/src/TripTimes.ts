import {parseDuration} from "@gb-transit/gtfs-schema/scalars";

/** The fields of a stop_times.txt row that hold a time. */
export interface TimedRow {
  trip_id: string;
  arrival_time?: string;
  departure_time?: string;
  start_pickup_drop_off_window?: string;
  end_pickup_drop_off_window?: string;
}

export const TIME_FIELDS = [
  "arrival_time", "departure_time", "start_pickup_drop_off_window", "end_pickup_drop_off_window"
] as const;

/** Room for any time of a trip, so that the earliest and latest pack into one number. */
const SCALE = 2 ** 24;

/**
 * The earliest and latest time of each trip, gathered a row at a time.
 *
 * Which service day a trip belongs to after its times move depends on its earliest, so this has
 * to be read before anything is converted. It holds one number a trip.
 */
export class TripTimes {

  private readonly trips = new Map<string, number>();
  private readonly parsed = new Map<string, number>();

  public add(row: TimedRow): void {
    for (const field of TIME_FIELDS) {
      const value = row[field];

      if (value) {
        const time = this.parse(value);
        const seen = this.trips.get(row.trip_id);

        this.trips.set(row.trip_id, seen === undefined
          ? time * SCALE + time
          : Math.min(time, Math.floor(seen / SCALE)) * SCALE + Math.max(time, seen % SCALE));
      }
    }
  }

  public first(tripId: string): number | undefined {
    const seen = this.trips.get(tripId);

    return seen === undefined ? undefined : Math.floor(seen / SCALE);
  }

  public last(tripId: string): number | undefined {
    const seen = this.trips.get(tripId);

    return seen === undefined ? undefined : seen % SCALE;
  }

  private parse(value: string): number {
    let time = this.parsed.get(value);

    if (time === undefined) {
      time = parseDuration(value);
      this.parsed.set(value, time);
    }

    return time;
  }

}
