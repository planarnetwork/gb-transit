---
"@gb-transit/gtfs-loader": minor
---

Keep the dates and days of a transfer.

A walk or link in `transfers.txt` may give `start_date`, `end_date` and `monday` to `sunday`, which
were dropped, so a weekend link was offered every day and one that had ended was still offered.
`Transfer` has them as the optional `startDate`, `endDate` and `days`, and `isTransferOpen` says
whether a transfer is open on a date. A day left empty in a row that gives others is not run on.
