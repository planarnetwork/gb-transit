import {describe, expect, it} from "vitest";
import {StopTimeRow, TransferType} from "@gb-transit/gtfs-schema";
import {formatDuration} from "@gb-transit/gtfs-schema/scalars";
import type {TimezoneFeed} from "../src/index";
import {calendar, calls, convert, feed, trip} from "./Fixtures";
import {anchor, basic, clip, instants, isRepeated, lost, openings, outside, runs, Run} from "./Expand";

/**
 * Feeds with random calendars, times, blocks and couplings, converted between random zones. Every
 * trip on every date has to be at the same stops at the same instants afterwards.
 */
const ZONES = [
  "UTC", "Europe/London", "Europe/Paris", "Europe/Athens", "America/New_York", "America/St_Johns",
  "America/Havana", "America/Asuncion", "Asia/Kolkata", "Asia/Kathmandu", "Australia/Lord_Howe",
  "Australia/Adelaide", "Pacific/Auckland", "Pacific/Chatham", "Pacific/Kiritimati",
  "Pacific/Honolulu", "Africa/Casablanca"
];

/** mulberry32 */
function random(seed: number) {
  return (below: number) => {
    seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t ^= t + Math.imul(t ^ t >>> 7, 61 | t);

    return Math.floor(((t ^ t >>> 14) >>> 0) / 4294967296 * below);
  };
}

const date = (day: number) => new Date(Date.UTC(2026, 0, 1 + day)).toISOString().slice(0, 10).replace(/-/g, "");

function build(next: (below: number) => number, zone: string): [TimezoneFeed, StopTimeRow[]] {
  const input = feed(zone);
  const stopTimes: StopTimeRow[] = [];

  for (let s = 0; s < 4; s++) {
    const id = `C${s}`;
    const start = next(700);

    if (next(4) > 0) {
      const days = Array.from({length: 7}, () => next(2)).join("");

      input.calendars.push(calendar(id, date(start), date(start + 1 + next(300)), days));
    }

    input.calendarDates[id] = Array.from({length: next(8) + 1}, () => ({
      service_id: id, date: date(start + next(300)), exception_type: 1 + next(2)
    })).filter((d, i, all) => all.findIndex(other => other.date === d.date) === i);
  }

  let arrived = 0;

  for (let t = 0; t < 8; t++) {
    const id = `T${t}`;
    let time = next(5) === 0 ? next(30) * 60 : next(30 * 60) * 60;

    // The second trip of a coupled pair leaves after the first has arrived
    if (t < 4 && t % 2 === 1) {
      time = arrived + next(60) * 60;
    }
    const times = Array.from({length: 2 + next(3)}, () => formatDuration(time += next(120) * 60));

    arrived = time;
    input.trips.push(trip(id, `C${next(4)}`, next(4) === 0 ? {block_id: `B${next(2)}`} : {}));
    stopTimes.push(...calls(id, ...times));

    if (next(5) === 0 && t >= 4) {
      const from = next(26 * 60) * 60;

      input.frequencies.push({
        trip_id: id, start_time: formatDuration(from), end_time: formatDuration(from + 3600), headway_secs: 900
      });
    }
  }

  for (let c = 0; c < 2; c++) {
    input.transfers.push({
      from_stop_id: "S1", to_stop_id: "S0", from_trip_id: `T${c * 2}`, to_trip_id: `T${c * 2 + 1}`,
      transfer_type: TransferType.InSeat, min_transfer_time: null
    });
  }

  return [input, stopTimes];
}

/** The couplings that can happen: the same service date, or the next where that is the only order. */
function coupled(input: TimezoneFeed, all: Run[]): string[] {
  const identity = (run: Run) =>
    `${run.tripId.split("~")[0]} ${run.calls[0].arrival} ${run.calls[0].stop}`;
  const byTrip = Map.groupBy(all, run => run.tripId);

  return input.transfers.flatMap(transfer => (byTrip.get(transfer.from_trip_id!) ?? []).flatMap(from =>
    (byTrip.get(transfer.to_trip_id!) ?? [])
      .filter(to => to.date === from.date)
      .map(to => `${identity(from)} > ${identity(to)}`)
  )).sort();
}

describe("random feeds", () => {

  it.each(Array.from({length: 300}, (_, seed) => seed))("keep their instants, seed %i", seed => {
    const next = random(seed);
    const from = ZONES[next(ZONES.length)];
    const to = ZONES[next(ZONES.length)];
    const [input, stopTimes] = build(next, from);
    const result = convert(input, stopTimes, to);

    expect(instants(result.feed, result.stopTimes, to), `${from} to ${to}`)
      .to.deep.equal(instants(input, stopTimes, from));

    for (const row of result.stopTimes) {
      expect(row.arrival_time.startsWith("-"), `${from} to ${to}`).to.equal(false);
    }

    const before = coupled(input, runs(input, stopTimes, from));
    const after = new Set(coupled(result.feed, runs(result.feed, result.stopTimes, to)));

    expect(before.filter(pair => !after.has(pair)), `${from} to ${to}`).to.deep.equal([]);
  });

});

/** Feeds of fixed links with random windows, dates and days, over a feed window of some months. */
describe("random fixed links", () => {

  const iso = (day: number) => date(day).replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");

  it.each(Array.from({length: 120}, (_, seed) => seed))("are open at the same instants, seed %i", seed => {
    const next = random(1000 + seed);
    const from = ZONES[next(ZONES.length)];
    const to = ZONES[next(ZONES.length)];
    const start = next(365);
    const end = start + 30 + next(400);
    const input = feed(from, {
      calendars: [calendar("W", date(start), date(end))],
      trips: [trip("T", "W")],
      feedInfo: [{
        feed_publisher_name: "P", feed_publisher_url: "u", feed_lang: "en",
        feed_start_date: date(start), feed_end_date: date(end), feed_version: null
      }]
    });

    for (let i = 0; i < 4; i++) {
      // Away from the small hours, when the clocks change and a time of day can be read twice
      const opens = 4 * 3600 + next(16 * 60) * 60;
      const closes = opens + 3600 + next(20 * 60) * 60;
      const clear = closes % 86400 < 4 * 3600 ? closes + 4 * 3600 : closes;
      const days = Array.from({length: 7}, () => next(3) > 0 ? 1 : 0) as (0 | 1)[];
      const [monday, tuesday, wednesday, thursday, friday, saturday, sunday] = days;

      input.transfers.push({
        from_stop_id: `S${i}`, to_stop_id: "T", transfer_type: TransferType.MinTime, min_transfer_time: 60,
        start_time: formatDuration(opens), end_time: formatDuration(clear),
        start_date: iso(start - 100 + next(200)), end_date: next(3) === 0 ? "2999-12-31" : iso(start + next(600)),
        monday, tuesday, wednesday, thursday, friday, saturday, sunday
      });
    }

    const result = convert(input, calls("T", "12:00:00"), to);
    const context = `${from} to ${to}`;
    // Away from the ends, where a window of one day reaches into the next
    const inside = [anchor("UTC", date(start + 3)), anchor("UTC", date(end - 3))] as const;
    const before = openings(input.transfers, from, date(start - 5), date(end + 500));
    const after = openings(result.feed.transfers, to, date(start - 5), date(end + 500));

    for (const [pair, open] of before) {
      const converted = after.get(pair) ?? [];

      // All that may be lost is beside an hour the new clocks repeat: up to an opening or a
      // closing which is in the second showing of it
      expect(lost(clip(open, ...inside), converted)
        .filter(([opens, closes]) => !isRepeated(opens, to) && !isRepeated(closes - 1, to)), context)
        .to.deep.equal([]);
      // Never open when the link was not, at any time up to more than a year beyond
      expect(outside(clip(converted, inside[0], anchor("UTC", date(end + 450))), open), context)
        .to.deep.equal([]);
    }
  });

});
