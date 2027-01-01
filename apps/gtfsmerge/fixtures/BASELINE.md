# Baseline changes

Every movement in `fixtures/tiny/golden` is written up here, with what changed
and why, so a diff in review can be checked against a reason rather than taken on
trust. CI fails a pull request that moves a golden without adding an entry.

## Absorbed into the monorepo

`fixtures/tiny/golden` is new: gtfsmerge had no fixtures at all, and no test
covering `MergeCommand`, `GTFSOutput`, `ZipOutput` or any of the six mergers.

The merged feed differs from what the standalone tool produced, in these ways
and no others:

**Distances are measured correctly.** Two bugs, both in the one part of the tool
with no test:

- The ruler was built at 46°N, central France. GB is 50–59°N. It is now 54, the
  middle of the island, and `--ruler-latitude` sets it for anywhere else.
- The coordinates were passed as `[latitude, longitude]`. Cheap Ruler takes
  `[longitude, latitude]`, as GeoJSON does. Every generated distance was
  therefore wrong by a factor of `1/cos(latitude)` on one axis: a gap of 328m at
  54°N was written as 557m, so `min_transfer_time` on a generated walk transfer
  was about 70% too long.

Only generated walk transfers are affected. A transfer the input feed declared is
carried through untouched.

**`stops.txt` gains `platform_code`.** The rail feed this repository builds says
which platform a boarding point is in that column, and a merge that did not write
it threw that away.

**`transfers.txt` gains `from_trip_id` and `to_trip_id`, and they are
renumbered.** A `transfer_type` 4 is a coupling between two named trips, and
without those columns the row says nothing. They are remapped along with every
other id in the feed; a coupling whose trip was dropped is dropped with it.
Before this, merging a feed containing couplings produced rows referring to trip
ids that no longer existed.

**Quoting is correct.** The hand-rolled CSV writer quoted a field containing a
comma but did not escape a quote inside it, and wrote `undefined` for a missing
value. The shared writer doubles an embedded quote, quotes on a newline too, and
writes an absent value as empty.

**A transfer the feed already declared is no longer duplicated.** Where an input
declared `A → B` but not `B → A`, the walk transfer generator wrote the pair
anyway, producing a second `A → B` with a different `min_transfer_time` — and
`transfers.txt` is the one file the merge does not deduplicate, so it reached the
output. The condition was `!exists || !reverseExists`; it is `&&`, because the
generator writes both directions. Inherited rather than introduced, but it sits
between the two distance bugs above and leaving it unmentioned would read as
examined and accepted.

**A file with no rows now has a header.** It used to be a zero-byte file.

**`--no-date-filter` keeps the calendars instead of dropping all of them.** The
test read `!filterBefore || end_date < filterBefore`, which is true whenever
there is no filter — so running without a date filter dropped every calendar in
every input, and the merged feed kept only the services `CalendarFactory` could
synthesise out of orphan `calendar_dates` rows. Found by the end-to-end merge in
`tests`, which merges without a filter: 128 rail trips came out as 14.

**A transfer to a stop nothing calls at is dropped.** Only the stops something
calls at are published, so such a transfer was a reference to a row that is not
in the feed. A rail feed publishes a station because a fixed link reaches it,
and this does not, so the two disagree about exactly those stations — 97 of the
337 transfers in a merged rail feed were dangling.

## Calendars say what the feed said

**A removed date is no longer a running one.** `CalendarFactory` read every
`calendar_dates` row as a date the service runs on, so a service described only
by its dates gained every date the feed had written down as a removal. Nothing in
the fixtures reached it before; `CalendarFactory.spec.ts` covers it now.

**A service that runs on no day is dropped, with its trips and their calls.** A
calendar naming no day, a range whose every running day is excluded, and a set of
dates that are all removals all describe a service nothing can be planned onto.

## The files a merge was dropping

The merge wrote eight files and dropped everything else, so `attributions.txt`,
`areas.txt`, `stop_areas.txt` and `feed_info.txt` did not survive being merged.
The golden gains all four, and the fixtures gain the rows to build them from.

**`attributions.txt`** is the union of the inputs', deduplicated on the whole
statement rather than on the organisation: the same body can be the authority for
two things under two licences, and both rows are true. Both fixtures name the DfT
for NaPTAN, so it appears once.

**`areas.txt` and `stop_areas.txt`** carry the Fares v2 station groups. A
membership follows the same two rules a transfer does — a call at a platform is a
call at the station above it, so `9100ALPHA1` is written as `910GALPHA`, and a
membership naming a stop nothing calls at is dropped, which is what happens to
`910GNOTCALLED`. The area it belonged to stays: an area with no members is a
group that nothing in this feed is in, which is true and harmless, and dropping
it would be the merge deciding the group no longer exists.

**`feed_info.txt`** is one row for a feed made of several, and there is no answer
here that is simply correct. The publisher is the first input's, the window is the
widest of the inputs', and the version names both, joined: `RAIL001+BUS001`.
Anything publishing a merged feed as its own should write this file itself rather
than take what falls out here.

**The golden's file list is now the test.** It read from a list spelled out in
the spec, so the four files above could have gone missing again without any test
noticing. It reads the golden directory instead.

## Blocks, shapes and frequencies

**`trips.txt` gains `block_id` and `shape_id`.** They were dropped as something
"a merge has nothing to put in", which was true of two rail feeds and is not true
of a bus feed, where both are populated. Both are renumbered rather than carried
across: a block is one vehicle working through a day and a shape is one line on
the ground, each named by the feed that published it and by nobody else, so two
feeds numbering a block `1` do not mean the same vehicle. The fixtures do exactly
that, and the merged feed gives them `1` and `2`.

**`shapes.txt` and `frequencies.txt` are written.** A shape is read in the same
pass as the calls — it needs the same thing to have happened first, the trips
renumbered — and streamed for the same reason: a national bus feed's shapes.txt
is 2.5GB. A shape no surviving trip is drawn along is dropped, which is what
happens to the fixture's `SHP2`, whose trip the date filter removes, and `SHP3`,
which no trip names. A frequency is renumbered onto its trip's new id and dropped
with a trip that did not survive.

`frequencies.txt` was not a file `@gb-transit/gtfs-schema` or
`@gb-transit/gtfs-loader` knew about. Both now do.

## The merged feed's validator baseline

Carrying `feed_info.txt` and `attributions.txt` through a merge moved three notices onto the merged
feed. All three are the rail feed's own, accepted in
[`apps/cif2gtfs/fixtures/mini/validator-baseline.json`](../../cif2gtfs/fixtures/mini/validator-baseline.json)
for the same reasons, and they appear here now only because the files they come from are no longer
dropped on the way through:

- `missing_feed_contact_email_and_url` — the rail feed has no contact address to publish.
- `service_window_outside_feed_period`, 24 of them — the rail feed's calendars run wider than the
  three month window it declares. The merged feed declares the window its inputs declared rather
  than widening it to cover their services, so it inherits the mismatch rather than papering over
  it with a window no publisher claimed.
- `unknown_column` — `attribution_licence`, the producer extension the spec permits and the
  validator does not know. It is the one column that says the terms, which is the whole point of the
  file.

`missing_recommended_file` is removed: it was `feed_info.txt`, and its reason said that neither
input had one the merge could carry. The rail feed did, and now it is carried.

## A membership is checked against the whole merged feed

`stop_areas.txt` gains `1072,9100BUSSTOP`. A membership naming a stop nothing calls
at is still dropped, but "nothing calls at it" was being decided against the feed
being written rather than against the merged feed: the rail feed naming a stop
only the bus feed serves lost the membership while the stop itself was published,
so the group came out quietly short of a member. The memberships are held until
every feed has been read and filtered once, against every feed's calls.

`transfers.txt` decides the same question the same way and is left alone. It is
older than this and its behaviour is the one the golden already records.

## The stop hierarchy survives a merge

`stops.txt`, `stop_times.txt` and `transfers.txt` all move, and the fixtures move with
them, because the merge no longer flattens every stop onto the station above it.

It used to publish only the parents, move every call onto them, and then clear
`location_type` and `parent_station` — which it had to, because a station with
calls at it and no children beneath it is rejected three ways by the validator.
The result answered "which station" and could not answer "which platform", and it
discarded the grouping a bus feed publishes for its own stops as well as the rail
feed's. That grouping is the thing that says a stand outside a station and a
platform inside it are one place to change at.

Now a call stays where its feed put it, a platform keeps its `parent_station`, a
station keeps `location_type` 1, and a stop is published if something calls at it
**or** it is the station above one that does. The validator is happy: no errors,
and the same twelve accepted notices as before.

The fixtures were written for the old behaviour and had both feeds calling at
`location_type` 1 stations, which no real feed does — checked against BODS London,
Scotland and Wales, where not one of 28 million calls is at a station. They now
model what those feeds actually contain: `910GBETA` gains the platform `9100BETA1`
its trains call at, and feed `b`'s bus calls at `9100ALPHABUS`, a stand outside
`910GALPHA` and grouped under it. So the merged feed has a rail platform and a bus
stand under one station, which is the multi-modal case in miniature.

**A walk is generated between stations, not between platforms.** A platform's
interchange is its station's - `parent_station` already says that reaching the
station reaches every platform under it - so a stop with a station above it takes
no part in generation. Otherwise one walk is written once per platform and
offered as several journeys. In the fixtures that is the difference between six
generated rows and twelve, and the walk from `9100BUSSTOP` is to `910GALPHA`.

**Transfers are generated through a grid rather than against every stop.** The
comparison was the whole cost of a merge at any real size: 321,570 stops is 51.7
billion pairs, about four hours. Cells one transfer distance wide make it nine
cell lookups per stop and seconds for the same answer.

**A membership is checked against what the feed contains, not what it calls at.**
With the calls at platforms, a fare area naming a station named something no
longer in `usedStops`, so every membership in a rail-and-bus merge was dropped
and `stop_areas.txt` came out as a header. The published set - what something
calls at, plus the stations above those - is worked out once and used by the
areas and the transfers alike.

## A stop code that names more than one station is left out

`stops.txt` loses the `stop_code` on four rows, and `b/stops.txt` gains the clash
that causes it: its bus station now carries `ALP`, which feed `a`'s Alpha already
uses and which neither is under.

A code is kept only where every stop carrying it is part of one station — swap a
stop for its `parent_station` where it has one, and see whether more than one id
is left. A station and its platforms collapse to the station and keep the code
they share; two unrelated stops stay two and lose it.

Merging the rail feed with the national bus feed, 2,777 codes are used by more
than one stop and 2,740 of those are a rail station and its own platforms sharing
a CRS code, which is right. The 37 that are left are the rule's business: 27 name
places miles apart — `74020` is both Northlands Avenue and Borkwood Way — and 10
name two stops of one place that the source gives no station to group them under,
like the two sides of Laurel Way or the two Millburngate stands. Neither kind can
tell a rider which stop is meant.

The rows are written by `end` rather than by `write`, because a code can be
shared across feeds and the answer is not known until the last of them has been
read. That holds every published stop until then: 321,275 of them, on the order
of 100MB against a merge that peaks at 3GB.

## A merge can move its feeds to one time zone

`fixtures/timezone/golden` is new, and `fixtures/tiny/golden` has not moved: it is
what `--timezone UTC` makes of the tiny feeds with `b` moved to `Europe/Paris`
(the test edits its `agency.txt`).

What to check it against:

- Both agencies are in `UTC`, and every stop says which zone it was in. A stop
  both feeds describe keeps the first feed's, `Europe/London`.
- The weekday service of both feeds runs through the clock change of 25 October
  2026, so it is two services, before and after, and its trips are written twice.
  London moves an hour in the first and not at all in the second, Paris two hours
  and then one. After the change the two feeds' calendars are still identical and
  still collapse onto one.
- The coupling and the frequency are written for both copies of their trips.
- The September replacement bus is wholly in summer time, so it is not split.
- `calendar.txt` starts at the date filter, 1 June, on the split services: the
  days before it would need other times.

