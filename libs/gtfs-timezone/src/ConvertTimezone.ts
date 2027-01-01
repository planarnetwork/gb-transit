import {
  AgencyRow, CalendarDateRow, CalendarRow, FeedInfoRow, FrequencyRow, StopRow, StopTimeRow,
  TransferRow, TripRow
} from "@gb-transit/gtfs-schema";
import {parseDuration, SECONDS_IN_DAY} from "@gb-transit/gtfs-schema/scalars";
import {formatTime, fromDay, toDay} from "./Dates";
import {LinkWindows} from "./LinkWindows";
import {Decision, Profiles} from "./Plan";
import {datesOf, moved, rowsFor, Service, ServiceRows} from "./Services";
import {canonicalTimezone, feedTimezone, Offsets, sameTimezone} from "./TimeZone";
import {TIME_FIELDS, TripTimes} from "./TripTimes";
import {UnionFind} from "./UnionFind";

/** Every row of a feed that holds a time, a date or a zone, or names a trip or a service. */
export interface TimezoneFeed {
  agencies: AgencyRow[];
  stops: StopRow[];
  trips: TripRow[];
  calendars: CalendarRow[];
  /** calendar_dates.txt by service_id. */
  calendarDates: Record<string, CalendarDateRow[]>;
  frequencies: FrequencyRow[];
  transfers: TransferRow[];
  feedInfo: FeedInfoRow[];
}

export interface ConvertOptions {
  /** The zone to write the feed in, as a time zone database name. */
  readonly timezone: string;
  /** Read from every row of stop_times.txt beforehand. */
  readonly tripTimes: TripTimes;
  /**
   * `YYYYMMDD`. Days before this are not worth splitting a service for. Where they would need
   * different times from the days after, they are dropped from the service.
   */
  readonly since?: string;
}

export interface StopTimeWriter {
  /** The row given may be changed, and what is emitted may be that row. */
  row(row: StopTimeRow): void;
  /** Emit anything held back. */
  end(): void;
}

export interface Conversion<F> {
  /** False where the feed is already in the zone, and `feed` is the one given. */
  readonly changed: boolean;
  /** Rows the conversion did not alter are shared with the feed given. */
  readonly feed: F;
  /** The stop_times.txt of the feed, converted a row at a time. */
  stopTimes(emit: (row: StopTimeRow) => void): StopTimeWriter;
  readonly warnings: string[];
}

/**
 * Write the times of a feed in another zone, so that every trip is at every stop at the same
 * instant as before.
 *
 * A GTFS time counts from noon less twelve hours on its service day, so one service day moves by
 * one amount. A service whose days move by different amounts, or whose trips move to different
 * days, is split, and its trips are repeated.
 */
export function convertTimezone<F extends TimezoneFeed>(input: F, options: ConvertOptions): Conversion<F> {
  const target = canonicalTimezone(options.timezone);
  const source = feedTimezone(input.agencies);

  if (sameTimezone(source, target)) {
    return {
      changed: false,
      feed: input,
      stopTimes: emit => ({row: emit, end: () => {}}),
      warnings: []
    };
  }

  return new Converter(input, source, target, options).run();
}

/** One service as it will be written: the days of the profiles, moved. */
interface Output {
  readonly day: number;
  readonly profiles: readonly number[];
  readonly offset: number;
}

/** One trip as it will be written. */
interface Variant {
  readonly output: Output;
  readonly seconds: number;
}

interface TripPlan {
  readonly variants: readonly Variant[];
  /** Whether days before `since` are dropped from the service. */
  readonly clipped: boolean;
}

/** The copies of a trip that is split, or whose times move. */
interface TripCopies {
  readonly variants: readonly Variant[];
  /** The trip_id of each copy. Absent where there is one, which keeps the trip's own. */
  readonly ids?: readonly string[];
}

const idOf = (copies: TripCopies, i: number, tripId: string) => copies.ids?.[i] ?? tripId;

interface PlannedService extends Service {
  readonly dates: number[];
  /** The dates of each profile. */
  readonly byProfile: Map<number, number[]>;
  /** The dates of `since` or later, or all of them where there are none. */
  readonly currentProfiles: number[];
  readonly outputs: Map<string, Output>;
  /** By the time the trip starts. */
  readonly plans: Map<number, TripPlan>;
  clipped: boolean;
}

/** A time no trip of which is moved off its day. */
const NOON = SECONDS_IN_DAY / 2;

class Converter<F extends TimezoneFeed> {

  private readonly source: Offsets;
  private readonly target: Offsets;
  private readonly profiles: Profiles;
  private readonly services = new Map<string, PlannedService>();
  private readonly since: number;
  private readonly frequencies: Map<string, FrequencyRow[]>;
  /** Trips whose rows change: every trip of a split service, or one with a time to move. */
  private readonly copies = new Map<string, TripCopies>();
  /** Shared by the trips of a plan with one copy, which is most of a feed. */
  private readonly single = new Map<TripPlan, TripCopies>();
  private readonly outputDates = new Map<Output, ReadonlySet<number>>();
  private minDay = 0;
  private maxDay = 0;

  constructor(
    private readonly input: F,
    private readonly sourceZone: string,
    private readonly targetZone: string,
    private readonly options: ConvertOptions
  ) {
    this.source = new Offsets(sourceZone);
    this.target = new Offsets(targetZone);
    this.profiles = new Profiles(this.source, this.target);
    this.since = options.since === undefined ? -Infinity : toDay(options.since);
    this.frequencies = Map.groupBy(input.frequencies, f => f.trip_id);
  }

  public run(): Conversion<F> {
    this.readServices();

    const plans = this.planTrips();
    const serviceIds = this.nameServices();
    const trips = this.writeTrips(plans, serviceIds);
    const {calendars, calendarDates} = this.writeCalendars(serviceIds);
    const windows = this.linkWindows();
    const warnings: string[] = [];
    const feed = {
      ...this.input,
      agencies: this.input.agencies.map(a => ({...a, agency_timezone: this.targetZone})),
      stops: this.input.stops.map(s => s.stop_timezone ? s : {...s, stop_timezone: this.sourceZone}),
      trips,
      calendars,
      calendarDates,
      frequencies: this.writeFrequencies(),
      transfers: this.writeTransfers(windows),
      feedInfo: this.input.feedInfo.map(info => ({
        ...info,
        feed_start_date: info.feed_start_date && fromDay(toDay(info.feed_start_date) + this.minDay),
        feed_end_date: info.feed_end_date && fromDay(toDay(info.feed_end_date) + this.maxDay)
      }))
    };

    if (windows.narrowed > 0) {
      warnings.push(
        `${windows.narrowed} fixed link rows are open for less than before in ${this.targetZone}: after `
        + `${windows.exactUntil} only the hours open all year, or on a night its clocks repeat an hour`
      );
    }

    return {changed: true, feed, stopTimes: emit => this.stopTimeWriter(emit), warnings};
  }

  private readServices(): void {
    const found = new Map<string, Service>();

    for (const calendar of this.input.calendars) {
      const id = String(calendar.service_id);

      found.set(id, {id, calendar, exceptions: this.input.calendarDates[id] ?? []});
    }

    for (const [id, exceptions] of Object.entries(this.input.calendarDates)) {
      if (!found.has(id)) {
        found.set(id, {id, exceptions});
      }
    }

    for (const service of found.values()) {
      const dates = datesOf(service);
      const byProfile = Map.groupBy(dates, day => this.profiles.of(day));
      const current = [...byProfile].filter(([, days]) => days[days.length - 1] >= this.since).map(([p]) => p);

      this.services.set(service.id, {
        ...service,
        dates,
        byProfile,
        currentProfiles: current.length > 0 ? current : [...byProfile.keys()],
        outputs: new Map(),
        plans: new Map(),
        clipped: false
      });
    }
  }

  /** The service of a trip, unless it never runs, when the trip has no instants to keep. */
  private serviceOf(trip: TripRow): PlannedService | undefined {
    const service = this.services.get(String(trip.service_id));

    return service && service.dates.length > 0 ? service : undefined;
  }

  private startOf(tripId: string): number | undefined {
    const rows = this.frequencies.get(tripId);

    return rows === undefined
      ? this.options.tripTimes.first(tripId)
      : Math.min(...rows.map(row => parseDuration(row.start_time)));
  }

  /**
   * The start each trip is decided by: its own, or the earliest of the trips it has to share a
   * service day with, being coupled to them or worked by the same vehicle.
   */
  private groupStarts(): number[] {
    const trips = this.input.trips;
    const groups = new UnionFind(trips.length);
    const indexes = new Map(trips.map((trip, i) => [trip.trip_id, i]));

    for (const transfer of this.input.transfers) {
      const from = indexes.get(transfer.from_trip_id ?? "");
      const to = indexes.get(transfer.to_trip_id ?? "");

      if (from !== undefined && to !== undefined && this.serviceOf(trips[from]) && this.serviceOf(trips[to])) {
        groups.join(from, to);
      }
    }

    const blocks = Map.groupBy(
      [...trips.keys()].filter(i => trips[i].block_id && this.serviceOf(trips[i])),
      i => trips[i].block_id!
    );

    for (const block of blocks.values()) {
      this.joinBlock(block, groups);
    }

    const starts = new Map<number, number>();
    const own = trips.map(trip => this.startOf(trip.trip_id));

    own.forEach((start, i) => {
      const group = groups.find(i);

      if (start !== undefined && start < (starts.get(group) ?? Infinity)) {
        starts.set(group, start);
      }
    });

    return trips.map((_, i) => starts.get(groups.find(i)) ?? NOON);
  }

  /** The trips of a block that are on the road on the same days. */
  private joinBlock(block: number[], groups: UnionFind): void {
    const byService = [...Map.groupBy(block, i => String(this.input.trips[i].service_id))]
      .map(([id, members]) => ({dates: this.services.get(id)!.dates, members}))
      .sort((a, b) => a.dates[0] - b.dates[0]);

    for (const {members} of byService) {
      members.forEach(i => groups.join(members[0], i));
    }

    const sets = byService.map(s => new Set(s.dates));

    for (let a = 0; a < byService.length; a++) {
      for (let b = a + 1; b < byService.length; b++) {
        if (byService[b].dates.some(day => sets[a].has(day))) {
          groups.join(byService[a].members[0], byService[b].members[0]);
        }
      }
    }
  }

  private planTrips(): (TripPlan | undefined)[] {
    const starts = this.groupStarts();

    return this.input.trips.map((trip, i) => {
      const service = this.serviceOf(trip);

      if (service === undefined) {
        return undefined;
      }

      let plan = service.plans.get(starts[i]);

      if (plan === undefined) {
        plan = this.plan(service, starts[i]);
        service.plans.set(starts[i], plan);
        service.clipped ||= plan.clipped;
      }

      return plan;
    });
  }

  private plan(service: PlannedService, start: number): TripPlan {
    const decisions = new Map<number, Decision>(
      [...service.byProfile.keys()].map(p => [p, this.profiles.decide(p, start)])
    );
    const key = (p: number) => `${decisions.get(p)!.day} ${decisions.get(p)!.seconds}`;
    const uniform = new Set([...service.byProfile.keys()].map(key)).size === 1;
    const profiles = uniform ? [...service.byProfile.keys()] : service.currentProfiles;
    const earliest = (p: number) => service.byProfile.get(p)!.find(day => day >= this.since)
      ?? service.byProfile.get(p)![0];
    const groups = [...Map.groupBy([...profiles].sort((a, b) => earliest(a) - earliest(b)), key).values()];

    return {
      clipped: !uniform && service.dates[0] < this.since && service.dates[service.dates.length - 1] >= this.since,
      variants: groups.map(group => {
        const {day, seconds, offset} = decisions.get(group[0])!;
        const sorted = group.sort((a, b) => a - b);
        // Days before `since` do not make two services of one
        const outputKey = `${day} ${sorted.filter(p => service.currentProfiles.includes(p)).join()}`;
        let output = service.outputs.get(outputKey);

        if (output === undefined) {
          output = {day, profiles: sorted, offset};
          service.outputs.set(outputKey, output);
          this.minDay = Math.min(this.minDay, day);
          this.maxDay = Math.max(this.maxDay, day);
        }

        return {output, seconds};
      })
    };
  }

  private nameServices(): Map<Output, string> {
    const taken = new Set(this.services.keys());
    const names = new Map<Output, string>();

    for (const service of this.services.values()) {
      for (const output of service.outputs.values()) {
        names.set(output, service.outputs.size === 1
          ? service.id
          : unused(`${service.id}~${suffix(output)}`, taken));
      }
    }

    return names;
  }

  private writeTrips(plans: (TripPlan | undefined)[], serviceIds: Map<Output, string>): TripRow[] {
    const taken = new Set(this.input.trips.map(t => t.trip_id));
    // Blocks whose trips are split over days, which need a name for each day they move by
    const movedBlocks = new Map<string, Set<number>>();

    this.input.trips.forEach((trip, i) => {
      if (trip.block_id) {
        const days = movedBlocks.get(trip.block_id) ?? new Set<number>();

        plans[i]?.variants.forEach(v => days.add(v.output.day));
        movedBlocks.set(trip.block_id, days);
      }
    });

    return this.input.trips.flatMap((trip, i) => {
      const plan = plans[i];

      if (plan === undefined) {
        return [trip];
      }

      const ids: string[] = [];
      const rows = plan.variants.map(({output}) => {
        const tripId = plan.variants.length === 1
          ? trip.trip_id
          : unused(`${trip.trip_id}~${suffix(output)}`, taken);
        const serviceId = serviceIds.get(output)!;
        const blockId = trip.block_id && output.day !== 0 && movedBlocks.get(trip.block_id)!.size > 1
          ? `${trip.block_id}~d${output.day}`
          : trip.block_id;

        ids.push(tripId);

        return tripId === trip.trip_id && serviceId === String(trip.service_id) && blockId === trip.block_id
          ? trip
          : {...trip, trip_id: tripId, service_id: serviceId, ...(blockId ? {block_id: blockId} : {})};
      });

      if (plan.variants.length > 1) {
        this.copies.set(trip.trip_id, {variants: plan.variants, ids});
      }
      else if (plan.variants[0].seconds !== 0) {
        let copies = this.single.get(plan);

        if (copies === undefined) {
          this.single.set(plan, copies = {variants: plan.variants});
        }

        this.copies.set(trip.trip_id, copies);
      }

      return rows;
    });
  }

  private writeCalendars(serviceIds: Map<Output, string>) {
    const calendars: CalendarRow[] = [];
    const calendarDates: Record<string, CalendarDateRow[]> = {};
    const add = ({calendar, dates}: ServiceRows, id: string) => {
      if (calendar !== undefined) {
        calendars.push(calendar);
      }

      if (dates.length > 0) {
        calendarDates[id] = dates;
      }
    };

    for (const service of this.services.values()) {
      if (service.outputs.size === 0) {
        add({calendar: service.calendar, dates: service.exceptions}, service.id);
      }

      for (const output of service.outputs.values()) {
        const id = serviceIds.get(output)!;
        const whole = !service.clipped && output.profiles.length === service.byProfile.size;

        if (whole && output.day === 0 && id === service.id) {
          add({calendar: service.calendar, dates: service.exceptions}, id);
        }
        else if (whole) {
          add(moved(service, id, output.day), id);
        }
        else {
          const dates = output.profiles
            .flatMap(p => service.byProfile.get(p)!)
            .filter(day => !service.clipped || day >= this.since)
            .sort((a, b) => a - b)
            .map(day => day + output.day);

          add(rowsFor(service, id, dates), id);
        }
      }
    }

    return {calendars, calendarDates};
  }

  private writeFrequencies(): FrequencyRow[] {
    return this.input.frequencies.flatMap(row => {
      const copies = this.copies.get(row.trip_id);

      if (copies === undefined) {
        return [row];
      }

      return copies.variants.map(({seconds}, i) => ({
        ...row,
        trip_id: idOf(copies, i, row.trip_id),
        start_time: formatTime(parseDuration(row.start_time) + seconds),
        end_time: formatTime(parseDuration(row.end_time) + seconds)
      }));
    });
  }

  /**
   * Links are exact over the dates feed_info gives, or those of the services where it gives
   * none, leaving out what is before `since`.
   */
  private linkWindows(): LinkWindows {
    const dates = (field: "feed_start_date" | "feed_end_date") =>
      this.input.feedInfo.flatMap(info => info[field] ? [toDay(info[field])] : []);
    const running = [...this.services.values()]
      .flatMap(({dates}) => {
        const first = dates.find(day => day >= this.since);

        return first === undefined ? [] : [{first, last: dates[dates.length - 1]}];
      });
    const starts = dates("feed_start_date");
    const ends = dates("feed_end_date");
    let first = starts.length > 0
      ? Math.min(...starts)
      : running.reduce((day, service) => Math.min(day, service.first), Infinity);
    const last = ends.length > 0
      ? Math.max(...ends)
      : running.reduce((day, service) => Math.max(day, service.last), -Infinity);

    first = Math.max(first, this.since);

    // A feed with no dates of its own has none to be exact over
    if (first === Infinity) {
      first = 0;
    }

    return new LinkWindows(this.source, this.target, first, Math.max(last, first - 1));
  }

  private writeTransfers(windows: LinkWindows): TransferRow[] {
    const trips = new Map(this.input.trips.map(trip => [trip.trip_id, trip]));

    return this.input.transfers.flatMap(row => windows.convert(row)).flatMap(transfer => {
      const {from_trip_id: from, to_trip_id: to} = transfer;
      const froms = this.copies.get(from ?? "")?.ids;
      const tos = this.copies.get(to ?? "")?.ids;

      if (froms === undefined && tos === undefined) {
        return [transfer];
      }

      // One end is split: every copy of it stands against the one trip at the other
      if (froms === undefined) {
        return tos!.map(id => ({...transfer, to_trip_id: id}));
      }

      if (tos === undefined) {
        return froms.map(id => ({...transfer, from_trip_id: id}));
      }

      const [a, b] = [this.copies.get(from!)!, this.copies.get(to!)!];
      const nextDay = this.followsNextDay(trips.get(from!)!, trips.get(to!)!);

      return froms.flatMap((fromId, i) => tos
        .filter((_, j) => {
          const other = this.datesOfOutput(trips.get(to!)!, b.variants[j].output);

          return [...this.datesOfOutput(trips.get(from!)!, a.variants[i].output)]
            .some(day => nextDay.some(later => other.has(day + later)));
        })
        .map(toId => ({...transfer, from_trip_id: fromId, to_trip_id: toId})));
    });
  }

  /** The days of the source feed a copy of a trip runs on. */
  private datesOfOutput(trip: TripRow, output: Output): ReadonlySet<number> {
    let dates = this.outputDates.get(output);

    if (dates === undefined) {
      const {byProfile} = this.services.get(String(trip.service_id))!;

      dates = new Set(output.profiles.flatMap(p => byProfile.get(p)!));
      this.outputDates.set(output, dates);
    }

    return dates;
  }

  /**
   * How many days after the first trip's service day the coupled trip's can be: none, or one for
   * a coupling across midnight.
   */
  private followsNextDay(from: TripRow, to: TripRow): number[] {
    const dates = new Set(this.services.get(String(from.service_id))!.dates);

    if (!this.services.get(String(to.service_id))!.dates.some(day => dates.has(day))) {
      return [0, 1];
    }

    const times = this.options.tripTimes;

    return (times.last(to.trip_id) ?? Infinity) < (times.first(from.trip_id) ?? 0) ? [1] : [0];
  }

  private stopTimeWriter(emit: (row: StopTimeRow) => void): StopTimeWriter {
    const cache = new Map<number, Map<string, string>>();
    const shift = (row: StopTimeRow, seconds: number) => {
      if (seconds === 0) {
        return;
      }

      let times = cache.get(seconds);

      if (times === undefined) {
        cache.set(seconds, times = new Map());
      }

      const fields = row as unknown as Record<string, string | undefined>;

      for (const field of TIME_FIELDS) {
        const value = fields[field];

        if (value) {
          let shifted = times.get(value);

          if (shifted === undefined) {
            times.set(value, shifted = formatTime(parseDuration(value) + seconds));
          }

          fields[field] = shifted;
        }
      }
    };
    const convert = (row: StopTimeRow, copies: TripCopies, i: number) => {
      const tripId = row.trip_id;

      row.trip_id = idOf(copies, i, tripId);
      shift(row, this.stopTimeSeconds(tripId, copies.variants[i].seconds));
      emit(row);
    };
    // The rows of a split trip are held until the trip ends, so each copy's rows stay together
    let held: StopTimeRow[] = [];
    let heldTrip: string | undefined;
    const release = () => {
      const copies = this.copies.get(heldTrip!)!;

      copies.variants.forEach((_, i) => held.forEach(row => convert({...row}, copies, i)));

      held = [];
      heldTrip = undefined;
    };

    return {
      row: row => {
        if (heldTrip !== undefined && row.trip_id !== heldTrip) {
          release();
        }

        const copies = this.copies.get(row.trip_id);

        if (copies === undefined) {
          emit(row);
        }
        else if (copies.variants.length === 1) {
          convert(row, copies, 0);
        }
        else {
          heldTrip = row.trip_id;
          held.push({...row});
        }
      },
      end: () => {
        if (heldTrip !== undefined) {
          release();
        }
      }
    };
  }

  /**
   * The stop times of a trip run by frequency are only offsets from each other, so where moving
   * them with the trip would make one negative they go a day later instead.
   */
  private stopTimeSeconds(tripId: string, seconds: number): number {
    const first = this.options.tripTimes.first(tripId);

    return first === undefined || first + seconds >= 0
      ? seconds
      : seconds + Math.ceil(-(first + seconds) / SECONDS_IN_DAY) * SECONDS_IN_DAY;
  }

}

/** `-0100`, or `+2300d-1` for a move of a day as well. */
function suffix({offset, day}: Output): string {
  const minutes = Math.round(Math.abs(offset) / 60);
  const pad = (n: number) => String(n).padStart(2, "0");

  return `${offset < 0 ? "-" : "+"}${pad(Math.floor(minutes / 60))}${pad(minutes % 60)}${day === 0 ? "" : `d${day}`}`;
}

function unused(name: string, taken: Set<string>): string {
  let candidate = name;

  for (let n = 2; taken.has(candidate); n++) {
    candidate = `${name}.${n}`;
  }

  taken.add(candidate);

  return candidate;
}
