import { describe, it, expect } from "vitest";
import type { Transfer } from "./GTFS.js";
import { isTransferOpen } from "./Transfer.js";

const unlimited: Transfer = { origin: "A", destination: "B", duration: 300, startTime: 0, endTime: 86399 };
const weekend = { 0: true, 1: false, 2: false, 3: false, 4: false, 5: false, 6: true };

describe("isTransferOpen", () => {

  it("is always open with no dates or days", () => {
    expect(isTransferOpen(unlimited, 20270106)).to.equal(true);
  });

  it("is open only on the days it runs", () => {
    const transfer = { ...unlimited, days: weekend };

    expect(isTransferOpen(transfer, 20270106)).to.equal(false);
    expect(isTransferOpen(transfer, 20270109)).to.equal(true);
    expect(isTransferOpen(transfer, 20270110)).to.equal(true);
  });

  it("is open from its first date to its last", () => {
    const transfer = { ...unlimited, startDate: 20270105, endDate: 20270107 };

    expect(isTransferOpen(transfer, 20270104)).to.equal(false);
    expect(isTransferOpen(transfer, 20270105)).to.equal(true);
    expect(isTransferOpen(transfer, 20270107)).to.equal(true);
    expect(isTransferOpen(transfer, 20270108)).to.equal(false);
  });

});
