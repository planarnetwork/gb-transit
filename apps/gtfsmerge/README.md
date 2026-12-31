![gtfsmerge](logo.png)

![npm](https://img.shields.io/npm/v/gtfsmerge.svg?style=flat-square)

gtfsmerge merges multiple GTFS feeds into a single one.

- Transfers are created between stops close enough to walk between
- Duplicate stops, agencies and routes are assumed to be the same and written once
- Calendars, calendar dates, routes, trips and stop times are re-indexed
- Identical calendars are merged into a single entry
- Calendars and calendar dates in the past are removed, along with their trips
- A calendar date with no calendar has one synthesised for it
- Unused stops are removed, and a transfer to one goes with it
- A call at a platform becomes a call at the station above it
- A `transfer_type` 4 coupling is carried through, pointing at the renumbered trips
- Routes can be removed based on their type (bus, rail, etc)
- The times of every feed can be moved into one time zone
- Fares files are not processed. Please raise an issue if you would like this feature

## Installation

```
npm install -g gtfsmerge
```

Requires [node 22](https://nodejs.org) or above. No `zip` binary is needed — the archive is written
in process.

## Usage

Every argument but the last is a feed to merge; the last is where the merged feed goes, as a `.zip`
or a directory:

```
gtfsmerge input1.zip input2.zip output.zip
```

The distance in kilometres within which transfers are generated for nearby stops:

```
gtfsmerge --transfer-distance 2 input1.zip input2.zip output.zip
```

A column a feed carries that the merge does not write of its own is passed through as the feed
wrote it, after the merge's own columns - the rail feed's transfers say which mode a fixed link is and
when it runs, and those arrive in the merged feed. A column only one of the feeds has is empty in the
rows of the others. A column naming something the merged feed does not have is not passed through: a
transfer's route ids, which the merge renumbers, and `level_id`, `network_id` and the flexible
services' locations and booking rules, whose files it does not write.

Stops with the same id in different feeds are assumed to be the same stop, and there is no way to
say otherwise. A GB rail feed from [`cif2gtfs`](../cif2gtfs) and a GB bus feed from
[`transxchange2gtfs`](../transxchange2gtfs) both name a stop by its ATCO code, so they merge without
any reconciliation. Feeds that disagree about what an id means have to be reconciled before they get
here.

## Time zones

A GTFS time is local to the agency's zone, and a feed has one zone for all its agencies. Merging
feeds from different zones does not change that by itself: each agency keeps its own
`agency_timezone` and every time is copied as written, so the merged feed breaks the specification
(the validator reports `inconsistent_agency_timezone`) and a planner which reads one zone for the
feed shows some of it hours out. The merge warns, naming the zones. Agencies with the same `agency_id` collapse
onto the first one, which loses the other zone altogether.

`--timezone` writes every feed in one zone before merging them:

```
gtfsmerge --timezone UTC gb.zip de.zip europe.zip
```

Every trip is at every stop at the same instant as before. `agency_timezone` becomes the zone given,
and `stop_timezone` says which zone each stop was in, so local times can still be shown; a stop
in several feeds takes the first one any of them gives. The times of a feed already in the zone are
not touched. A feed whose agencies are in different zones is an error.

Where a clock change moves a service's times by one amount on some days and another on others, the
service is split and its trips written once for each, so a feed running through a clock change can
come out considerably bigger. A trip whose first time would be before midnight moves to the service
day before, with times past 24:00. What is done with each column, and what cannot be converted, is
in [`@gb-transit/gtfs-timezone`](../../libs/gtfs-timezone/README.md).

`--date-filter` applies to the dates as each feed wrote them, before they move, so a service can
end up a day before the cutoff. Each feed being converted is read once more, to find when its trips
start.

Routes can be removed based on their type:

```
gtfsmerge --remove-route-types 0,1,4 input1.zip input2.zip output.zip
```

Anything that finished before today is dropped. `--no-date-filter` keeps it all; `--date-filter
20260601` pins the cutoff, which is what you want for a reproducible merge:

```
gtfsmerge --date-filter 20260601 input1.zip input2.zip output.zip
```

Generated transfer distances use a flat-earth approximation calibrated at one latitude, 54 by
default, which is the middle of Great Britain. Elsewhere:

```
gtfsmerge --ruler-latitude 40 input1.zip input2.zip output.zip
```

`gtfsmerge --help` lists everything.

## Memory

A whole feed is held in memory while it is merged, so `bin/gtfsmerge.sh` runs node with
`--max-old-space-size=8000`. `stop_times.txt` is the only file that has to be buffered, and only
because the stop times cannot be renumbered until the trips have been — a two pass read would remove
the largest allocation in the tool.

`--timezone` adds one number for each trip of the feed being converted, and a copy of each trip it
splits. Calls are still streamed.

## Contributing

This lives in the [dtd2mysql monorepo](../..). See its README for how to run the tests.

`fixtures/tiny` is two hand-written feeds covering the edges that merging two real feeds does not
reach, and `fixtures/tiny/golden` is what they merge to, committed as text so a change in behaviour
arrives as a readable diff. `UPDATE_GOLDEN=1 yarn vitest run` regenerates it; every movement needs an
entry in [`fixtures/BASELINE.md`](fixtures/BASELINE.md), and CI checks that it has one.

## License

This software is licensed under [GNU GPLv3](https://www.gnu.org/licenses/gpl-3.0.en.html).
