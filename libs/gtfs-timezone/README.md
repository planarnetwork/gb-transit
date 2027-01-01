# @gb-transit/gtfs-timezone

Change the time zone a GTFS feed's times are written in, so that every trip is at every stop at the
same instant as before.

```
npm install @gb-transit/gtfs-timezone
```

## Usage

```ts
import {createReadStream} from "node:fs";
import {readFeed, readFeedRows} from "@gb-transit/gtfs-loader";
import {convertTimezone, TripTimes} from "@gb-transit/gtfs-timezone";

const rows = await readFeedRows(createReadStream("gtfs.zip"), [
  "agency.txt", "stops.txt", "trips.txt", "calendar.txt", "calendar_dates.txt",
  "frequencies.txt", "transfers.txt", "feed_info.txt"
]);

// stop_times.txt is read twice and never held: first for when each trip starts
const tripTimes = new TripTimes();

await readFeed(createReadStream("gtfs.zip"), {"stop_times.txt": row => tripTimes.add(row)});

const {feed, stopTimes, warnings} = convertTimezone({
  agencies: rows["agency.txt"],
  stops: rows["stops.txt"],
  trips: rows["trips.txt"],
  calendars: rows["calendar.txt"],
  calendarDates: Object.fromEntries(Map.groupBy(rows["calendar_dates.txt"], d => String(d.service_id))),
  frequencies: rows["frequencies.txt"],
  transfers: rows["transfers.txt"],
  feedInfo: rows["feed_info.txt"]
}, {timezone: "UTC", tripTimes});

// then to convert each call, which can become several
const writer = stopTimes(row => output.write(row));

await readFeed(createReadStream("gtfs.zip"), {"stop_times.txt": row => writer.row(row)});
writer.end();
```

`feed` holds the converted rows, sharing those that did not change with the ones given. Where the
feed is already in the zone, `changed` is false and `feed` is the object passed in.

`since`, a `YYYYMMDD` date, says that earlier days are over: they do not cause a service to be
split, and are dropped from a service where they would need other times from the days after.

`canonicalTimezone`, `feedTimezone` and `sameTimezone` are the checks the conversion makes, for a
caller that wants to make them first.

## How it converts

A GTFS time counts from noon less twelve hours, local time, on its service day, in the agency's
zone. One service day therefore moves by one amount: the offset of the target zone at noon less the
offset of the source zone at noon. A trip crossing a clock change needs nothing more.

- **A service whose days move by different amounts is split**, one service for each, each with its
  own dates, and its trips are repeated with their calls, frequencies and transfers. The ids made
  are the old one, `~` and the change in offset: `T~-0100`. A day moved is added: `T~+2300d-1`.
  A service that moves by one amount keeps its ids.
- **A trip whose first time would be negative goes to the service day before**, with 24 hours added,
  and its calendar goes back with it. The target offset is the one of the day it arrives on.
- **A trip the move would put past midnight goes to the day after**, less 24 hours. A planner that
  loads the day asked for and the day before finds a trip at 24:10 only by looking at the day
  before, and one at 48:10 not at all, so a move does not leave a trip further past its service day
  than the feed had it. A trip the feed already wrote at 24:00 or later is left on its day: the
  producer chose it.
- **Coupled trips and the trips of a block are moved together**, to the day the earliest of them
  needs, so they stay on one service day. The others of the group can then run past 24:00, or past
  48:00 where the block is longer than a day. A `block_id` whose trips are split across days is
  given a `~d-1` for the moved ones.
- Times of 24:00 and over are valid GTFS and are written where they arise.

Time zone rules come from the `Intl` of the Node running the conversion. Rules for dates some years
ahead are its extrapolation of the current ones.

## Every time, date and zone in a feed

| File and column | What is done |
|---|---|
| `agency.agency_timezone` | Becomes the target. Agencies in different zones are an error naming them. |
| `stops.stop_timezone` | Filled with the source zone where empty, kept otherwise. Never used to convert a time. |
| `stop_times.arrival_time`, `departure_time` | Moved. |
| `stop_times.start_pickup_drop_off_window`, `end_pickup_drop_off_window` | Moved, where the row has them. |
| `calendar` days, `start_date`, `end_date` | Split, and moved with trips that change day. |
| `calendar_dates.date` | Split and moved with the calendar. A split service may list many more dates than before. |
| `trips.service_id`, `trip_id`, `block_id` | Changed only for split services and moved blocks. |
| `frequencies.start_time`, `end_time` | Moved with the trip, and they decide its day. The trip's calls, which are only offsets from each other, move too, a day later if one would be negative. |
| `frequencies.headway_secs`, `exact_times` | Unchanged. |
| `transfers.from_trip_id`, `to_trip_id` | Point at the copies that run on the same days, or the next day for a coupling across midnight. |
| `transfers.min_transfer_time` | A duration, unchanged. |
| `transfers.start_time`, `end_time`, `start_date`, `end_date`, `monday` to `sunday` | The fixed link windows a GB feed adds. Moved as clock times; see below. |
| `feed_info.feed_start_date`, `feed_end_date` | Widened by a day where a service moved off it. |
| `attributions`, `routes`, `shapes`, `areas`, `levels`, `pathways`, `fare_*` durations | Hold no time of day, date or zone. |
| `timeframes.start_time`, `end_time`, `service_id` | **Not converted.** Fares are not read. |
| `booking_rules.prior_notice_*` | **Not converted.** Booking rules are not read. |
| `translations.record_id`, `record_sub_id` | **Not converted.** A translation naming a split trip does not follow its copies. |
| `links.start_time`, `end_time` and dates | **Not converted.** This repository's own file, which gtfsmerge turns into transfers without its window. |
| Any other column | **Not converted**, including a time or date a producer added itself. |

## Fixed link windows

A window is a time of day with dates and weekdays, and `transfers.txt` can hold several rows for a
pair of stops, so a link is written to be open at the same instants as before.

- Over the dates of the feed (`feed_info.txt`, or the services' where it gives none, and at most ten
  years from the first) there is a row for each run of dates whose hours move alike, with its own
  dates and window.
- A window crossing a midnight of the new zone is two rows, one with its weekdays and dates moved a
  day.
- Where every day moves alike the link keeps its dates and stays one row, or two.
- Links are often dated to 2038 or 2999. The days after the feed's are one last row with the hours
  open throughout them, narrower than the truth; where there are none it is left out. `warnings`
  counts the rows narrowed.
- Days before the feed's first are dropped where they would need other hours, and so is a link which
  ended before it.
- A link open all day, seven days a week is left as it is. Where its dates begin or end inside the
  feed, they now do so at midnight in the target zone.
- These rows are outside what GTFS allows: a second row for a pair of stops is a `duplicate_key`
  error to the MobilityData validator, and software may keep only one of them. gtfsmerge itself
  joins the rows of a pair in a feed it reads into one, covering all of them, so merging a converted
  feed again widens its windows.
- A row cannot say which of the two showings of a repeated hour it means. An opening or closing in
  the second, on the night the new zone puts its clocks back, is narrowed, and counted.

`@gb-transit/gtfs-loader` reads only the hours of these rows, not their dates or weekdays. There a
link with several rows looks open in the hours of any of them: up to an hour longer in each season.

## Limits

- Trips of a service that never runs are left as they were.
- A calendar with no `start_date` or `end_date` is an error.
- A service running for decades is split over all of it, which can mean many thousands of rows of
  `calendar_dates.txt`.

## Contributing

Issues, pull requests and the source live at
[planarnetwork/gb-transit](https://github.com/planarnetwork/gb-transit). This is `libs/gtfs-timezone`
in that repository.

## License

This software is licensed under [GNU GPLv3](https://www.gnu.org/licenses/gpl-3.0.en.html).
