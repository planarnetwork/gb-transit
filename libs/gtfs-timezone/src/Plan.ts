import {SECONDS_IN_DAY} from "@gb-transit/gtfs-schema/scalars";
import {Offsets} from "./TimeZone";

/**
 * What happens to the trips of a service day: the days it moves by, and the seconds added to its
 * times. `offset` is the difference of the two zones, which is the seconds less the day moved.
 */
export interface Decision {
  readonly day: number;
  readonly seconds: number;
  readonly offset: number;
}

/**
 * The days of a feed, grouped by everything about them that a decision depends on: the offset of
 * the source zone at noon, and of the target zone on the days around it.
 *
 * A feed of a year has a handful of these, however many days and trips it has.
 */
export class Profiles {

  private readonly ids = new Map<string, number>();
  private readonly offsets: number[][] = [];
  private readonly days = new Map<number, number>();

  constructor(
    private readonly source: Offsets,
    private readonly target: Offsets
  ) {}

  /** How far a trip can move: no two zones are more than 26 hours apart. */
  private static readonly REACH = 2;

  public of(day: number): number {
    let profile = this.days.get(day);

    if (profile === undefined) {
      const source = this.source.atNoon(day);
      const offsets: number[] = [];

      for (let k = -Profiles.REACH; k <= Profiles.REACH; k++) {
        offsets.push(this.target.atNoon(day + k) - source);
      }

      const key = offsets.join();

      profile = this.ids.get(key);

      if (profile === undefined) {
        profile = this.offsets.push(offsets) - 1;
        this.ids.set(key, profile);
      }

      this.days.set(day, profile);
    }

    return profile;
  }

  /**
   * Which service day a trip whose first time is `start` belongs to, and what is added to it.
   *
   * It stays unless its first time would be negative, when it goes back, or the move would put it
   * further past midnight than the feed had it, when it goes forward.
   */
  public decide(profile: number, start: number): Decision {
    const offsets = this.offsets[profile];
    const offset = (day: number) => offsets[day + Profiles.REACH];
    const seconds = (day: number) => offset(day) - day * SECONDS_IN_DAY;
    const limit = (Math.floor(start / SECONDS_IN_DAY) + 1) * SECONDS_IN_DAY;
    let day = 0;

    while (day > -Profiles.REACH && start + seconds(day) < 0) {
      day--;
    }

    while (day < Profiles.REACH && start + seconds(day) >= limit && start + seconds(day + 1) >= 0) {
      day++;
    }

    return {day, seconds: seconds(day), offset: offset(day)};
  }

}
