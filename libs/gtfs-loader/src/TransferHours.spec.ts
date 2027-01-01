import { describe, it, expect } from "vitest";
import type { Transfer } from "./GTFS.js";
import {
  getTransferHours, isOpenAllDay, lastSetOffTime, setOffTime, walkArrival, walkDeparture
} from "./TransferHours.js";

const at = (hours: number, minutes = 0) => hours * 3600 + minutes * 60;
const NEVER = Number.MAX_SAFE_INTEGER;

// 2027-01-09 is a Saturday
const SATURDAY = 20270109;
const saturdays = { 0: false, 1: false, 2: false, 3: false, 4: false, 5: false, 6: true };

const morning: Transfer = { origin: "A", destination: "B", duration: at(0, 10), startTime: at(6), endTime: at(7) };
const always: Transfer = { origin: "A", destination: "B", duration: at(0, 10), startTime: 0, endTime: NEVER };

const hoursOf = (transfer: Transfer) => getTransferHours(transfer, SATURDAY);
const setOff = (transfer: Transfer, ready: number) => setOffTime(hoursOf(transfer), ready);

describe("setOffTime", () => {

  it.each([
    [at(5), at(6)],
    [at(6), at(6)],
    [at(7), at(7)],
    [at(7, 1), at(30)],
    [at(23, 30), at(30)],
    [at(29), at(30)],
    [at(30, 10), at(30, 10)],
    [at(31, 1), NEVER]
  ])("sets off on a link open from six to seven when ready at %i", (ready, expected) => {
    expect(setOff(morning, ready)).to.equal(expected);
  });

  it("never sets off on a link on a date it is not open", () => {
    expect(setOff({ ...always, endDate: 20270108 }, at(5))).to.equal(NEVER);
  });

  it("shuts a link which is not open the next date at midnight", () => {
    const today = { ...always, days: saturdays };

    expect(setOff(today, at(23, 59))).to.equal(at(23, 59));
    expect(setOff(today, at(24))).to.equal(NEVER);
    expect(setOff({ ...morning, days: saturdays }, at(8))).to.equal(NEVER);
  });

  it("shuts a link past the end of the next day", () => {
    expect(setOff(always, at(48))).to.equal(at(48));
    expect(setOff(always, at(48, 1))).to.equal(NEVER);
  });

  it.each([
    [at(0, 1), at(23, 59), true],
    [0, at(23, 58), true],
    [at(0, 2), at(23, 59), false],
    [at(6), at(7), false]
  ])("takes a link open from %i to %i as open all day: %s", (startTime, endTime, allDay) => {
    expect(isOpenAllDay(hoursOf({ ...always, startTime, endTime }))).to.equal(allDay);
  });

});

describe("lastSetOffTime", () => {

  it.each([
    [at(6, 30), at(6, 30)],
    [at(12), at(7)],
    [at(30, 10), at(30, 10)],
    [at(29), at(7)]
  ])("sets off on a link open from six to seven by %i", (deadline, expected) => {
    expect(lastSetOffTime(hoursOf(morning), deadline)).to.equal(expected);
  });

});

describe("walking", () => {

  const on: Transfer = { ...always, origin: "B", destination: "C" };

  it("waits for a link which is shut", () => {
    expect(walkArrival([on, morning], SATURDAY, at(5))).to.equal(at(6, 10));
    expect(walkDeparture([on, morning], SATURDAY, at(6, 30))).to.equal(at(6, 10));
  });

});
