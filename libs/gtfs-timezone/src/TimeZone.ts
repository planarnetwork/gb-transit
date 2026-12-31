import {AgencyRow} from "@gb-transit/gtfs-schema";
import {MILLISECONDS_PER_DAY} from "./Dates";

/**
 * The name as the time zone database writes it, or an error for a name it does not have.
 *
 * Intl also takes offsets such as `+01:00`, which are not names GTFS allows.
 */
export function canonicalTimezone(name: string): string {
  let resolved: string;

  try {
    resolved = new Intl.DateTimeFormat("en-US", {timeZone: name}).resolvedOptions().timeZone;
  }
  catch {
    throw new Error(`Unknown time zone "${name}"`);
  }

  if (/^[+-]/.test(resolved)) {
    throw new Error(`Unknown time zone "${name}": a GTFS time zone is a name such as Europe/London`);
  }

  return resolved.toLowerCase() === name.toLowerCase() ? resolved : name;
}

/**
 * Whether two names are the one zone, such as `Etc/UTC` and `UTC`.
 */
export function sameTimezone(a: string, b: string): boolean {
  const resolve = (name: string) =>
    new Intl.DateTimeFormat("en-US", {timeZone: name}).resolvedOptions().timeZone;

  return resolve(a) === resolve(b);
}

/**
 * The zone every agency of a feed shares, which is the zone its times are written in.
 */
export function feedTimezone(agencies: readonly AgencyRow[]): string {
  if (agencies.length === 0) {
    throw new Error("The feed has no agency, so nothing says which time zone its times are in");
  }

  const describe = (agency: AgencyRow) => `${agency.agency_id ?? agency.agency_name} (${agency.agency_timezone})`;
  const unset = agencies.find(agency => !agency.agency_timezone);

  if (unset !== undefined) {
    throw new Error(`Agency ${unset.agency_id ?? unset.agency_name} has no agency_timezone`);
  }

  const zone = canonicalTimezone(agencies[0].agency_timezone);
  const other = agencies.find(agency => !sameTimezone(canonicalTimezone(agency.agency_timezone), zone));

  if (other !== undefined) {
    throw new Error(
      `The agencies of a feed must share one time zone, but these differ: ${describe(agencies[0])}, ${describe(other)}`
    );
  }

  return zone;
}

/**
 * The offset of a zone from UTC, in seconds, at noon on a day.
 */
export class Offsets {

  private readonly format: Intl.DateTimeFormat;
  private readonly cache = new Map<number, number>();

  constructor(zone: string) {
    this.format = new Intl.DateTimeFormat("en-US", {
      timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric",
      hour: "numeric", minute: "numeric", second: "numeric"
    });
  }

  /** `day` counts days from 1 January 1970. */
  public atNoon(day: number): number {
    let offset = this.cache.get(day);

    if (offset === undefined) {
      const noon = day * MILLISECONDS_PER_DAY + MILLISECONDS_PER_DAY / 2;
      // The offset at noon UTC places local noon, and the offset there is the answer
      offset = this.at(noon - this.at(noon) * 1000);
      this.cache.set(day, offset);
    }

    return offset;
  }

  /**
   * The instant, in seconds, of a clock reading `seconds` after midnight on a day. A reading
   * the clocks show twice is the first of the two, and one they skip is moved forward.
   */
  public instant(day: number, seconds: number): number {
    const local = day * 86400 + seconds;
    const before = this.offsetAt(local - 86400);
    const after = this.offsetAt(local + 86400);

    if (before === after) {
      return local - before;
    }

    const fits = [before, after].map(offset => local - offset).filter(i => this.offsetAt(i) === local - i);

    return fits.length > 0 ? Math.min(...fits) : local - before;
  }

  /** What the clocks read at an instant, as seconds from midnight on 1 January 1970. */
  public clock(instant: number): number {
    return instant + this.offsetAt(instant);
  }

  private offsetAt(seconds: number): number {
    return this.at(seconds * 1000);
  }

  private at(instant: number): number {
    const parts: Record<string, number> = {};

    for (const part of this.format.formatToParts(instant)) {
      parts[part.type] = Number(part.value);
    }

    const local = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);

    return Math.round((local - instant) / 1000);
  }

}
