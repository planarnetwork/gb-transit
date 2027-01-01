import {describe, expect, it} from "vitest";
import {TransferType, TransferRow, StopRow} from "@gb-transit/gtfs-schema";
import {canonicalTimezone, convertTimezone, feedTimezone, TripTimes} from "./index";
import {calendar, calls, convert, feed, agency, trip} from "../test/Fixtures";
import {instants, serviceDates} from "../test/Expand";

const preserves = (
  input: ReturnType<typeof feed>, stopTimes: ReturnType<typeof calls>, zone: string, to: string
) => {
  const result = convert(input, stopTimes, to);

  expect(instants(result.feed, result.stopTimes, to)).to.deep.equal(instants(input, stopTimes, zone));

  return result;
};

describe("the zone of a feed", () => {

  it("is the one its agencies share", () => {
    expect(feedTimezone([agency("Europe/London", "A"), agency("Europe/London", "B")])).to.equal("Europe/London");
  });

  it("is an error naming the agencies where they differ", () => {
    expect(() => feedTimezone([agency("Europe/London", "A"), agency("Europe/Paris", "B")]))
      .to.throw("A (Europe/London), B (Europe/Paris)");
  });

  it("is an error where no agency says", () => {
    expect(() => feedTimezone([])).to.throw("agency");
    expect(() => feedTimezone([agency("")])).to.throw("agency_timezone");
  });

  it("is an error for a zone nobody has heard of", () => {
    expect(() => canonicalTimezone("Europe/Atlantis")).to.throw("Unknown time zone \"Europe/Atlantis\"");
    expect(() => canonicalTimezone("+01:00")).to.throw("Unknown time zone");
  });

  it("takes a name in any case and writes it properly", () => {
    expect(canonicalTimezone("europe/paris")).to.equal("Europe/Paris");
  });

});

describe("converting to the zone the feed is already in", () => {

  it("changes nothing", () => {
    const input = feed("Europe/London", {
      calendars: [calendar("W", "20260101", "20261231")], trips: [trip("T", "W")],
      stops: [{stop_id: "S0", stop_timezone: null} as StopRow]
    });
    const stopTimes = calls("T", "00:10:00", "1:00:00");
    const result = convert(input, stopTimes, "europe/london");

    expect(result.changed).to.equal(false);
    expect(result.feed).to.equal(input);
    expect(result.stopTimes).to.deep.equal(stopTimes);
  });

});

describe("a service with one shift", () => {

  it("keeps its ids and moves its times", () => {
    const input = feed("Europe/London", {
      calendars: [calendar("W", "20260101", "20261231")], trips: [trip("T", "W")]
    });
    const result = preserves(input, calls("T", "09:00:00", "10:30:00"), "Europe/London", "Europe/Paris");

    expect(result.feed.trips).to.deep.equal(input.trips);
    expect(result.feed.calendars).to.deep.equal(input.calendars);
    expect(result.stopTimes.map(s => s.arrival_time)).to.deep.equal(["10:00:00", "11:30:00"]);
    expect(result.feed.agencies[0].agency_timezone).to.equal("Europe/Paris");
  });

  it("moves times back for a zone to the east of the target, and on for one to the west", () => {
    const input = feed("America/New_York", {
      calendars: [calendar("W", "20260105", "20260109")], trips: [trip("T", "W")]
    });
    const result = preserves(input, calls("T", "09:00:00"), "America/New_York", "UTC");

    expect(result.stopTimes[0].arrival_time).to.equal("14:00:00");
  });

  it("moves by 30 and 45 minutes", () => {
    for (const [zone, time] of [["Asia/Kolkata", "06:30:00"], ["Asia/Kathmandu", "06:15:00"]]) {
      const input = feed(zone, {calendars: [calendar("W", "20260105", "20260109")], trips: [trip("T", "W")]});

      expect(preserves(input, calls("T", "12:00:00"), zone, "UTC").stopTimes[0].arrival_time).to.equal(time);
    }
  });

});

describe("a service spanning a clock change", () => {

  const input = feed("Europe/London", {
    calendars: [calendar("W", "20260101", "20261231", "1111100")], trips: [trip("T", "W")]
  });

  it("is split into a service for each shift, with its trips repeated", () => {
    const result = preserves(input, calls("T", "09:00:00", "10:00:00"), "Europe/London", "UTC");

    expect(result.feed.trips.map(t => t.trip_id).sort()).to.deep.equal(["T~+0000", "T~-0100"]);
    expect(result.feed.trips.map(t => t.service_id).sort()).to.deep.equal(["W~+0000", "W~-0100"]);
    expect(result.stopTimes.map(s => `${s.trip_id} ${s.arrival_time}`)).to.deep.equal([
      "T~+0000 09:00:00", "T~+0000 10:00:00", "T~-0100 08:00:00", "T~-0100 09:00:00"
    ]);

    const [winter, summer] = ["W~+0000", "W~-0100"].map(id => serviceDates(result.feed, id));

    expect(winter.filter(d => summer.includes(d))).to.deep.equal([]);
    expect([...winter, ...summer].sort()).to.deep.equal(serviceDates(input, "W"));
  });

  it("makes the same ids every time, avoiding any already taken", () => {
    const run = () => convert(input, calls("T", "09:00:00"), "UTC").feed;

    expect(run()).to.deep.equal(run());

    const taken = feed("Europe/London", {
      calendars: [...input.calendars, calendar("W~-0100", "20260105", "20260109")],
      trips: [...input.trips, trip("T~-0100", "W~-0100")]
    });
    const ids = convert(taken, calls("T", "09:00:00"), "UTC").feed.trips.map(t => t.trip_id);

    expect(new Set(ids).size).to.equal(ids.length);
  });

  it("splits where only the target changes", () => {
    const utc = feed("UTC", {calendars: input.calendars, trips: input.trips});
    const result = preserves(utc, calls("T", "09:00:00"), "UTC", "Europe/London");

    expect(result.feed.trips.length).to.equal(2);
  });

  it("splits where the zones change on different dates", () => {
    const result = preserves(input, calls("T", "09:00:00"), "Europe/London", "America/New_York");

    expect(result.feed.trips.map(t => t.trip_id).sort()).to.deep.equal(["T~-0400", "T~-0500"]);
  });

  it("splits services described only by dates", () => {
    const dated = feed("Europe/London", {
      calendarDates: {D: [
        {service_id: "D", date: "20260301", exception_type: 1},
        {service_id: "D", date: "20260701", exception_type: 1}
      ]},
      trips: [trip("T", "D")]
    });
    const result = preserves(dated, calls("T", "09:00:00"), "Europe/London", "UTC");

    expect(result.feed.calendars).to.deep.equal([]);
    expect(Object.keys(result.feed.calendarDates).sort()).to.deep.equal(["D~+0000", "D~-0100"]);
  });

  it("converts a trip crossing the skipped hour from the noon of its service day", () => {
    const night = feed("Europe/London", {
      calendars: [calendar("N", "20260328", "20260329")], trips: [trip("T", "N")]
    });

    preserves(night, calls("T", "00:30:00", "03:30:00"), "Europe/London", "UTC");
    preserves(night, calls("T", "00:30:00", "03:30:00"), "Europe/London", "America/Havana");
  });

  it("handles zones that change by odd amounts and on odd dates", () => {
    for (const zone of ["Australia/Lord_Howe", "Africa/Casablanca", "Pacific/Chatham", "America/Havana"]) {
      preserves(input, calls("T", "00:15:00", "23:50:00"), "Europe/London", zone);
    }
  });

});

describe("a trip moved off its service day", () => {

  const input = feed("Europe/Paris", {
    calendars: [calendar("M", "20260105", "20260125", "1000000")],
    calendarDates: {M: [
      {service_id: "M", date: "20260112", exception_type: 2},
      {service_id: "M", date: "20260115", exception_type: 1}
    ]},
    trips: [trip("T", "M")],
    feedInfo: [{
      feed_publisher_name: "P", feed_publisher_url: "u", feed_lang: "en",
      feed_start_date: "20260105", feed_end_date: "20260125", feed_version: null
    }]
  });

  it("goes back a day, with its weekdays and exceptions, when its first time would be negative", () => {
    const result = preserves(input, calls("T", "00:30:00", "01:30:00"), "Europe/Paris", "UTC");

    expect(result.feed.trips).to.deep.equal(input.trips);
    expect(result.feed.calendars).to.deep.equal([calendar("M", "20260104", "20260124", "0000001")]);
    expect(result.feed.calendarDates.M.map(d => d.date)).to.deep.equal(["20260111", "20260114"]);
    expect(result.stopTimes.map(s => s.arrival_time)).to.deep.equal(["23:30:00", "24:30:00"]);
    expect(result.feed.feedInfo[0].feed_start_date).to.equal("20260104");
  });

  it("splits from the trips of its service which stay", () => {
    const both = {...input, trips: [trip("T", "M", {block_id: "B"}), trip("U", "M")]};
    const result = preserves(
      both, [...calls("T", "00:30:00"), ...calls("U", "12:00:00")], "Europe/Paris", "UTC"
    );

    expect(result.feed.trips.map(t => t.trip_id)).to.deep.equal(["T", "U"]);
    expect(new Set(result.feed.trips.map(t => t.service_id)).size).to.equal(2);
  });

  it("takes the target's offset on the day it ends up on", () => {
    // London puts its clocks forward on 29 March: the 28th is +00:00 there and the 29th +01:00
    const utc = feed("UTC", {calendars: [calendar("S", "20260329", "20260329")], trips: [trip("T", "S")]});
    const result = preserves(utc, calls("T", "00:30:00"), "UTC", "America/New_York");

    expect(result.feed.calendars[0].start_date).to.equal("20260328");
    preserves(utc, calls("T", "22:30:00"), "UTC", "Europe/London");
  });

  it("goes forward a day when the shift takes every time past midnight", () => {
    const result = preserves(input, calls("T", "23:30:00", "24:30:00"), "Europe/Paris", "Asia/Kolkata");

    expect(result.stopTimes[0].arrival_time).to.equal("04:00:00");
  });

  it("leaves a trip the feed already wrote past midnight on its day", () => {
    const result = preserves(input, calls("T", "24:30:00"), "Europe/Paris", "Europe/Athens");

    expect(result.stopTimes[0].arrival_time).to.equal("25:30:00");
    expect(result.feed.calendars).to.deep.equal(input.calendars);
  });

  it("keeps the trips of a block on one day", () => {
    const block = {...input, trips: [trip("T", "M", {block_id: "B"}), trip("U", "M", {block_id: "B"})]};
    const result = preserves(
      block, [...calls("T", "00:30:00"), ...calls("U", "12:00:00")], "Europe/Paris", "UTC"
    );

    expect(new Set(result.feed.trips.map(t => t.service_id)).size).to.equal(1);
    expect(result.stopTimes.map(s => s.arrival_time)).to.deep.equal(["23:30:00", "35:00:00"]);
  });

});

describe("frequencies", () => {

  it("moves the window with the trip, and repeats it for a split trip", () => {
    const input = feed("Europe/London", {
      calendars: [calendar("W", "20260301", "20260430")], trips: [trip("T", "W")],
      frequencies: [{trip_id: "T", start_time: "06:00:00", end_time: "08:00:00", headway_secs: 1800}]
    });
    const result = preserves(input, calls("T", "00:00:00", "00:20:00"), "Europe/London", "UTC");

    expect(result.feed.frequencies.map(f => `${f.trip_id} ${f.start_time} ${f.end_time}`).sort()).to.deep.equal([
      "T~+0000 06:00:00 08:00:00", "T~-0100 05:00:00 07:00:00"
    ]);
  });

  it("takes the day from the window rather than from the pattern's times", () => {
    const input = feed("Europe/Paris", {
      calendars: [calendar("W", "20260105", "20260109")], trips: [trip("T", "W")],
      frequencies: [{trip_id: "T", start_time: "00:30:00", end_time: "02:00:00", headway_secs: 1800}]
    });
    const result = preserves(input, calls("T", "00:00:00", "00:20:00"), "Europe/Paris", "UTC");

    expect(result.feed.frequencies[0].start_time).to.equal("23:30:00");
  });

});

describe("transfers between trips", () => {

  const coupling = (from: string, to: string): TransferRow => ({
    from_stop_id: "S1", to_stop_id: "S0", from_trip_id: from, to_trip_id: to,
    transfer_type: TransferType.InSeat, min_transfer_time: null
  });

  it("couples the halves that run on the same days", () => {
    const input = feed("Europe/London", {
      calendars: [calendar("W", "20260101", "20261231")],
      trips: [trip("A", "W"), trip("B", "W")],
      transfers: [coupling("A", "B")]
    });
    const result = preserves(
      input, [...calls("A", "09:00:00", "10:00:00"), ...calls("B", "10:05:00", "11:00:00")], "Europe/London", "UTC"
    );

    expect(result.feed.transfers.map(t => `${t.from_trip_id} ${t.to_trip_id}`).sort())
      .to.deep.equal(["A~+0000 B~+0000", "A~-0100 B~-0100"]);
  });

  it("moves both coupled trips to the same day", () => {
    const input = feed("Europe/Paris", {
      calendars: [calendar("W", "20260105", "20260109")],
      trips: [trip("A", "W"), trip("B", "W")],
      transfers: [coupling("A", "B")]
    });
    const result = preserves(
      input, [...calls("A", "00:10:00", "01:00:00"), ...calls("B", "03:00:00", "04:00:00")], "Europe/Paris", "UTC"
    );

    expect(new Set(result.feed.trips.map(t => t.service_id)).size).to.equal(1);
    expect(result.feed.transfers).to.deep.equal(input.transfers);
  });

  it("couples a trip to the one leaving on the next day's service", () => {
    const input = feed("Europe/London", {
      calendars: [calendar("F", "20260101", "20261231", "0000100"), calendar("S", "20260101", "20261231", "0000010")],
      trips: [trip("A", "F"), trip("B", "S")],
      transfers: [coupling("A", "B")]
    });
    const result = preserves(
      input, [...calls("A", "22:00:00", "23:00:00"), ...calls("B", "02:00:00", "03:00:00")], "Europe/London", "UTC"
    );
    const pairs = result.feed.transfers.map(t => `${t.from_trip_id} ${t.to_trip_id}`);

    expect(pairs).to.include.members(["A~+0000 B~+0000", "A~-0100 B~-0100"]);
  });

});

describe("fixed link windows", () => {

  const link = (extra: Partial<TransferRow>): TransferRow => ({
    from_stop_id: "S0", to_stop_id: "S1", transfer_type: TransferType.MinTime, min_transfer_time: 60,
    start_date: "2026-01-01", end_date: "2026-12-31",
    monday: 1, tuesday: 1, wednesday: 1, thursday: 1, friday: 1, saturday: 1, sunday: 1, ...extra
  });
  const windows = (
    extra: Partial<TransferRow>, zone: string, to: string,
    days = calendar("W", "20260101", "20261231"), info?: [string, string]
  ) => {
    const result = convert(feed(zone, {
      calendars: [days], trips: [trip("T", "W")], transfers: [link(extra)],
      feedInfo: info === undefined ? [] : [{
        feed_publisher_name: "P", feed_publisher_url: "u", feed_lang: "en",
        feed_start_date: info[0], feed_end_date: info[1], feed_version: null
      }]
    }), calls("T", "09:00:00"), to);
    const rows = result.feed.transfers.map(row => [
      row.start_date, row.end_date, row.start_time, row.end_time,
      [row.monday, row.tuesday, row.wednesday, row.thursday, row.friday, row.saturday, row.sunday].join("")
    ].join(" "));

    return {rows, warnings: result.warnings};
  };

  it("keeps one row, with its dates, where the shift is the same all year", () => {
    const {rows, warnings} = windows({start_time: "05:30:00", end_time: "22:59:00"}, "Europe/London", "Europe/Paris");

    expect(rows).to.deep.equal(["2026-01-01 2026-12-31 06:30:00 23:59:00 1111111"]);
    expect(warnings).to.deep.equal([]);
  });

  it("keeps one row through nights both zones change their clocks", () => {
    const {rows, warnings} = windows(
      {start_time: "01:30:00", end_time: "22:00:00", end_date: "2999-12-31"}, "Europe/London", "Europe/Paris"
    );

    expect(rows).to.deep.equal(["2026-01-01 2999-12-31 02:30:00 23:00:00 1111111"]);
    expect(warnings).to.deep.equal([]);
  });

  it("writes a row for each run of dates with the same difference", () => {
    const {rows, warnings} = windows({start_time: "06:00:00", end_time: "13:00:00"}, "Europe/London", "UTC");

    expect(rows).to.deep.equal([
      "2026-01-01 2026-03-28 06:00:00 13:00:00 1111111",
      "2026-03-29 2026-10-24 05:00:00 12:00:00 1111111",
      "2026-10-25 2026-12-31 06:00:00 13:00:00 1111111"
    ]);
    expect(warnings).to.deep.equal([]);
  });

  it("writes two rows for a window crossing a midnight, with the days of the part moved", () => {
    const {rows} = windows(
      {start_time: "00:10:00", end_time: "05:00:00", monday: 1, tuesday: 0, wednesday: 0, thursday: 0,
        friday: 0, saturday: 0, sunday: 0}, "Europe/Paris", "UTC", calendar("W", "20260105", "20260120"),
      ["20260105", "20260120"]
    );

    expect(rows.slice(0, 2)).to.deep.equal([
      "2026-01-04 2026-01-18 23:10:00 24:00:00 0000001",
      "2026-01-05 2026-01-19 00:00:00 04:00:00 1000000"
    ]);
  });

  it("is narrowed only after the feed's own dates, and says so", () => {
    const {rows, warnings} = windows(
      {start_time: "06:00:00", end_time: "13:00:00", end_date: "2999-12-31"}, "Europe/London", "UTC",
      calendar("W", "20260101", "20261231"), ["20260101", "20260401"]
    );

    expect(rows).to.deep.equal([
      "2026-01-01 2026-03-28 06:00:00 13:00:00 1111111",
      "2026-03-29 2026-04-01 05:00:00 12:00:00 1111111",
      "2026-04-02 2999-12-31 06:00:00 12:00:00 1111111"
    ]);
    expect(warnings.join()).to.include("after 2026-04-01 only the hours open all year");
  });

  it("leaves out the days after where no hour is open in every season", () => {
    const {rows, warnings} = windows(
      {start_time: "06:00:00", end_time: "06:30:00", end_date: "2030-12-31"}, "Europe/London", "UTC",
      calendar("W", "20260101", "20261231"), ["20260101", "20260201"]
    );

    expect(rows).to.deep.equal(["2026-01-01 2026-02-01 06:00:00 06:30:00 1111111"]);
    expect(warnings.join()).to.include("open for less");
  });

  it("opens after the repeated hour rather than an hour early", () => {
    // New York reads 01:30 twice on 1 November 2026, the second time at 06:30 UTC
    const {rows, warnings} = windows(
      {start_time: "06:30:00", end_time: "09:00:00", start_date: "2026-11-01", end_date: "2026-11-01"},
      "UTC", "America/New_York"
    );

    expect(rows).to.deep.equal(["2026-11-01 2026-11-01 02:30:00 04:00:00 1111111"]);
    expect(warnings.join()).to.include("open for less");
  });

  it("leaves a link open all day, every day, as it is", () => {
    const {rows, warnings} = windows(
      {start_time: "00:01:00", end_time: "23:59:00", end_date: "2026-06-30"}, "Europe/London", "Asia/Tokyo"
    );

    expect(rows).to.deep.equal(["2026-01-01 2026-06-30 00:01:00 23:59:00 1111111"]);
    expect(warnings).to.deep.equal([]);
  });

});

describe("stops", () => {

  it("keeps the zone a stop had and gives the rest the feed's own", () => {
    const input = feed("Europe/London", {
      stops: [
        {stop_id: "S0", stop_timezone: null} as StopRow,
        {stop_id: "S1", stop_timezone: "Europe/Dublin"} as StopRow
      ]
    });

    expect(convert(input, [], "UTC").feed.stops.map(s => s.stop_timezone))
      .to.deep.equal(["Europe/London", "Europe/Dublin"]);
  });

});

describe("dates before since", () => {

  const input = feed("Europe/London", {
    calendars: [calendar("W", "20250601", "20260131")], trips: [trip("T", "W")]
  });

  it("do not split a service, and are dropped where they would be wrong", () => {
    const result = convert(input, calls("T", "09:00:00"), "UTC", "20260101");

    expect(result.feed.trips).to.deep.equal(input.trips);
    expect(result.feed.calendars).to.deep.equal([calendar("W", "20260101", "20260131")]);
  });

  it("are kept where the shift is right for them too", () => {
    const result = convert(input, calls("T", "09:00:00"), "Europe/Paris", "20260101");

    expect(result.feed.calendars).to.deep.equal(input.calendars);
  });

});

describe("what cannot be converted", () => {

  it("is an error for a time that cannot be read", () => {
    const tripTimes = new TripTimes();

    expect(() => calls("T", "soon").forEach(row => tripTimes.add(row))).to.throw("soon");
  });

  it("is an error for a calendar without dates", () => {
    const input = feed("Europe/London", {calendars: [calendar("W", "", "")], trips: [trip("T", "W")]});

    expect(() => convertTimezone(input, {timezone: "UTC", tripTimes: new TripTimes()})).to.throw("W");
  });

});
