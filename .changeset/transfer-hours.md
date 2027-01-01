---
"@gb-transit/gtfs-loader": minor
---

Say when a transfer with opening hours is walked.

`getTransferHours(transfer, date)` gives the hours of a transfer on a date, and `setOffTime` when a
passenger ready at one sets off: then if it is open, or when it next opens that day or the next.
After midnight a transfer must be open on the next date too. `lastSetOffTime`, `walkArrival` and
`walkDeparture` work journeys out within those hours.
