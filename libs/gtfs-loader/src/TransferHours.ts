import type { DateNumber, Time, Transfer } from "./GTFS.js";
import { addDays } from "./DateUtil.js";
import { isTransferOpen } from "./Transfer.js";

const DAY = 24 * 60 * 60;
const prepared = new WeakMap<Transfer, TransferHours & { date: DateNumber }>();

/** When a transfer can be set off on, on a date: from opens to closes each day, and no later than until */
export interface TransferHours {
  opens: Time;
  closes: Time;
  until: Time;
}

/** The hours of a transfer on a date. Those of the last date asked for are kept, as planners ask often */
export function getTransferHours(transfer: Transfer, date: DateNumber): TransferHours {
  let hours = prepared.get(transfer);

  if (hours?.date !== date) {
    // hours leaving out no more than a minute or two at midnight, such as 00:01 to 23:59, are no limit
    const allDay = transfer.startTime <= 60 && transfer.endTime >= DAY - 120;

    hours = {
      date,
      opens: allDay ? 0 : transfer.startTime,
      closes: allDay ? DAY - 1 : Math.min(transfer.endTime, DAY - 1),
      until: !isTransferOpen(transfer, date) ? -1 : isTransferOpen(transfer, addDays(date, 1)) ? 2 * DAY : DAY - 1
    };
    prepared.set(transfer, hours);
  }

  return hours;
}

/**
 * When a passenger ready at a transfer sets off on it: then if it is open, or else when it next is,
 * that day or the next, and never (MAX_SAFE_INTEGER) if that is past until.
 */
export function setOffTime({ opens, closes, until }: TransferHours, ready: Time): Time {
  const clock = ready % DAY;
  const setOff = clock < opens ? ready - clock + opens : clock > closes ? ready - clock + DAY + opens : ready;

  return setOff > until ? Number.MAX_SAFE_INTEGER : setOff;
}

/** The latest time, no later than the one given, at which a transfer can be set off on */
export function lastSetOffTime({ opens, closes, until }: TransferHours, deadline: Time): Time {
  const latest = Math.min(deadline, until);
  const clock = latest % DAY;

  return clock < opens ? latest - clock - DAY + closes : clock > closes ? latest - clock + closes : latest;
}

/** Whether these hours shut the transfer at no time of day */
export function isOpenAllDay({ opens, closes }: TransferHours): boolean {
  return opens === 0 && closes === DAY - 1;
}

/** When transfers walked one after another from a time end, waiting for any which is shut */
export function walkArrival(transfers: Transfer[], date: DateNumber, time: Time): Time {
  return transfers.reduce((at, t) => setOffTime(getTransferHours(t, date), at) + t.duration, time);
}

/** The latest time to set off on transfers walked one after another so as to finish them by a deadline */
export function walkDeparture(transfers: Transfer[], date: DateNumber, deadline: Time): Time {
  return transfers.reduceRight((by, t) => lastSetOffTime(getTransferHours(t, date), by - t.duration), deadline);
}
