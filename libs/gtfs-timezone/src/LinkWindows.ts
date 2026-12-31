import {TransferRow} from "@gb-transit/gtfs-schema";
import {parseDuration, SECONDS_IN_DAY} from "@gb-transit/gtfs-schema/scalars";
import {formatTime, fromDay, toDay, weekday, WEEKDAYS} from "./Dates";
import {Offsets} from "./TimeZone";

/** The most days a feed's links are written out exactly for. */
const EXACT_DAYS = 3653;

/** Days that cover every difference two zones have, where they are not looked at one by one. */
const SAMPLE_DAYS = 731;

/** A window on one day, so many days from the day the link said. */
interface Piece {
  readonly shift: number;
  readonly opens: number;
  readonly closes: number;
}

/** What a link becomes on one day. */
interface Windows {
  readonly pieces: readonly Piece[];
  /** Whether it is open for less than it was, the new clocks having no way to say an instant. */
  readonly narrowed: boolean;
}

/** Days `from` to `until` on which the link becomes the same windows. */
interface Run extends Windows {
  readonly from: number;
  until: number;
  readonly key: string;
}

/** The link as the row has it, in seconds and days. */
interface Link {
  readonly days: boolean[];
  readonly opens: number;
  readonly closes: number;
  readonly from?: number;
  readonly until?: number;
}

/**
 * The opening hours of fixed links, which are columns a GB feed adds to transfers.txt: a time of
 * day from and to, the dates and the days of the week they hold.
 *
 * These are clock times rather than GTFS service day times. Over the dates of the feed a row is
 * written as one row for each run of days whose hours move alike, and two where the window
 * crosses a midnight of the new zone, so it is open at the same instants as before. Links are
 * often dated to run for decades, so the days after are one last row holding the hours open
 * throughout them: narrower than the truth where the zones change their clocks differently.
 */
export class LinkWindows {

  /** Rows open for less, on some day, than the link they came from. */
  public narrowed = 0;
  private readonly cache = new Map<string, Windows>();
  private readonly last: number;

  /**
   * @param first the first day of the feed
   * @param last the last, after which links are not written out day by day
   */
  constructor(
    private readonly source: Offsets,
    private readonly target: Offsets,
    private readonly first: number,
    last: number
  ) {
    this.last = Math.min(last, first + EXACT_DAYS - 1);
  }

  /** The day after which links are no longer exact. */
  public get exactUntil(): string {
    return fromDay(this.last, "-");
  }

  public convert(transfer: TransferRow): TransferRow[] {
    const link = read(transfer);

    if (link === undefined) {
      return [transfer];
    }

    const runs = this.runs(link);
    const uniform = runs.every(run => run.key === runs[0]?.key) && this.sameBefore(link, runs[0]);

    if (runs.some(run => run.narrowed)) {
      this.narrowed++;
    }

    if (!uniform) {
      return runs.flatMap(run => run.pieces.map(piece => write(transfer, link, piece, run.from, run.until)));
    }

    // Alike on every day, so the row keeps the dates the feed gave it
    const [run] = runs;

    if (run === undefined) {
      return [];
    }

    const unchanged = run.pieces.length === 1 && run.pieces[0].shift === 0
      && run.pieces[0].opens === link.opens && run.pieces[0].closes === link.closes;

    return unchanged
      ? [transfer]
      : run.pieces.map(piece => write(transfer, link, piece, link.from, link.until));
  }

  /** The runs of the days of the feed, then one of the days after. */
  private runs(link: Link): Run[] {
    const runs: Run[] = [];
    const from = Math.max(link.from ?? this.first, this.first);
    const until = Math.min(link.until ?? this.last, this.last);

    for (let day = from; day <= until; day++) {
      if (link.days[weekday(day)]) {
        append(runs, day, day, this.windows(link, day));
      }
    }

    const after = Math.max(link.from ?? this.last + 1, this.last + 1);

    if (link.until === undefined || link.until >= after) {
      this.after(link, runs, after);
    }

    return runs;
  }

  /** One run for every day after, holding the hours open under each difference the zones have. */
  private after(link: Link, runs: Run[], from: number): void {
    const differences = new Set<number>();
    const end = Math.min(link.until ?? Infinity, from + SAMPLE_DAYS - 1);

    for (let day = from; day <= end; day++) {
      if (link.days[weekday(day)]) {
        differences.add(this.difference(day));
      }
    }

    if (differences.size > 0) {
      // From the latest any of them opens to the earliest any of them closes
      append(runs, from, link.until ?? Infinity, {
        pieces: split(link.opens + Math.max(...differences), link.closes + Math.min(...differences)),
        narrowed: differences.size > 1
      });
    }
  }

  /** Whether days before the feed's, which the link also covers, move as `run` does. */
  private sameBefore(link: Link, run: Run | undefined): boolean {
    const until = Math.min(link.until ?? Infinity, this.first - 1);

    for (let day = Math.max(link.from ?? -Infinity, this.first - SAMPLE_DAYS); day <= until; day++) {
      if (link.days[weekday(day)] && run !== undefined && keyOf(this.windows(link, day).pieces) !== run.key) {
        return false;
      }
    }

    return true;
  }

  private windows({opens, closes}: Link, day: number): Windows {
    const key = `${day} ${opens} ${closes}`;
    let windows = this.cache.get(key);

    if (windows === undefined) {
      windows = this.windowsOn(opens, closes, day);
      this.cache.set(key, windows);
    }

    return windows;
  }

  private windowsOn(opens: number, closes: number, day: number): Windows {
    const start = this.source.instant(day, opens);
    const end = this.source.instant(day, closes);
    const difference = this.difference(day);

    // The difference at noon names the same instants on all but some nights the clocks change,
    // and keeping to it there saves those nights rows of their own
    if (this.target.instant(day, opens + difference) === start
      && this.target.instant(day, closes + difference) === end) {
      return {pieces: split(opens + difference, closes + difference), narrowed: false};
    }

    const midnight = day * SECONDS_IN_DAY;
    const from = this.target.clock(start);
    const until = this.target.clock(end);
    // A reading the new clocks show twice is taken as the first of the two. That closes a link
    // early, which only narrows it, but would open it early, so an opening is moved on
    const early = start - this.target.instant(0, from);

    return {
      pieces: split(from + early - midnight, until - midnight),
      narrowed: early > 0 || end > this.target.instant(0, until)
    };
  }

  /** Seconds the clocks of the two zones differ by at noon. */
  private difference(day: number): number {
    return this.target.atNoon(day) - this.source.atNoon(day);
  }

}

/**
 * The window of a row, or nothing for a row which holds no time of day to move: no window and
 * no limit on its days, or open all day, seven days a week. Moving that would close it for some
 * hours of every day, where leaving it only misplaces the ends of its dates.
 */
function read(transfer: TransferRow): Link | undefined {
  const days = WEEKDAYS.map(day => transfer[day] === undefined || transfer[day] === null
    || Number(transfer[day]) === 1);
  const from = transfer.start_date ? toDay(transfer.start_date) : undefined;
  const until = transfer.end_date ? toDay(transfer.end_date) : undefined;
  const timed = Boolean(transfer.start_time || transfer.end_time);
  const everyDay = days.every(Boolean);

  if (!timed && everyDay && from === undefined && until === undefined) {
    return undefined;
  }

  const opens = transfer.start_time ? parseDuration(transfer.start_time) : 0;
  let closes = transfer.end_time ? parseDuration(transfer.end_time) : SECONDS_IN_DAY;

  // Give or take the minute either side of midnight a feed leaves
  if (everyDay && opens <= 60 && closes >= SECONDS_IN_DAY - 120) {
    return undefined;
  }

  if (closes < opens) {
    closes += SECONDS_IN_DAY;
  }

  return {days, opens, closes, from, until};
}

/** A window in seconds from a midnight, as a window within each day it covers. */
function split(opens: number, closes: number): Piece[] {
  const pieces: Piece[] = [];

  if (closes <= opens) {
    return pieces;
  }

  for (let shift = Math.floor(opens / SECONDS_IN_DAY); shift * SECONDS_IN_DAY < closes; shift++) {
    const midnight = shift * SECONDS_IN_DAY;

    pieces.push({
      shift,
      opens: Math.max(opens - midnight, 0),
      closes: Math.min(closes - midnight, SECONDS_IN_DAY)
    });
  }

  return pieces;
}

function keyOf(pieces: readonly Piece[]): string {
  return pieces.map(p => `${p.shift} ${p.opens} ${p.closes}`).join();
}

function append(runs: Run[], from: number, until: number, {pieces, narrowed}: Windows): void {
  const key = keyOf(pieces);
  const last = runs[runs.length - 1];

  if (last !== undefined && last.key === key && last.narrowed === narrowed) {
    last.until = until;
  }
  else {
    runs.push({from, until, pieces, key, narrowed});
  }
}

/** The row for one piece, over the days `from` to `until` of the link. */
function write(
  transfer: TransferRow, link: Link, {shift, opens, closes}: Piece, from?: number, until?: number
): TransferRow {
  const separator = /^\d{8}$/.test(transfer.start_date ?? transfer.end_date ?? "") ? "" : "-";
  const date = (day: number | undefined) =>
    day === undefined || day === Infinity ? undefined : fromDay(day + shift, separator);
  const row = {...transfer, start_time: formatTime(opens), end_time: formatTime(closes)};

  if (shift !== 0) {
    WEEKDAYS.forEach((day, i) => row[WEEKDAYS[((i + shift) % 7 + 7) % 7]] = transfer[day]);
  }

  // Kept as the feed wrote them where the dates have not moved
  row.start_date = shift === 0 && from === link.from ? transfer.start_date : date(from);
  row.end_date = shift === 0 && until === link.until ? transfer.end_date : date(until);

  return row;
}
