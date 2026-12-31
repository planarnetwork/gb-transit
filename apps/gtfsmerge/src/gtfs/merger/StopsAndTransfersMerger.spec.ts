import {describe, it, expect} from "vitest";
import CheapRuler from "cheap-ruler";
import {StopRow, TransferRow, TransferType} from "@gb-transit/gtfs-schema";
import {StopsAndTransfersMerger} from "./StopsAndTransfersMerger";
import {collect, stop} from "./Fixtures";

describe("StopsAndTransfersMerger", () => {

  const merger = (distance = 1.6) => {
    const stops = collect<StopRow>();
    const transfers = collect<TransferRow>();

    return {
      stops,
      transfers,
      merger: new StopsAndTransfersMerger(stops, transfers, new CheapRuler(54), distance)
    };
  };

  /**
   * The stops are written by `end`, not by `write`: whether a stop_code names one
   * station is a question about the merged feed, so the rows wait for the last
   * of it.
   */
  it("publishes only the stops something calls at", async () => {
    const {stops, merger: m} = merger(0);

    await m.write([stop("used", 51.5, -0.1), stop("unused", 52, -1)], [], {}, {used: true}, {});
    await m.end();

    expect(stops.rows.map(s => s.stop_id)).to.deep.equal(["used"]);
  });

  // The rows are the merger's own copies and it writes to them, as the other
  // mergers do, so each case builds its own.
  const coded = (): StopRow[] => [
    {...stop("platform", 51.5, -0.1), stop_code: "ABA", parent_station: "station"},
    {...stop("station", 51.5, -0.1), stop_code: "ABA", location_type: 1}
  ];

  it("clears a stop code that two stations share", async () => {
    const {stops, merger: m} = merger(0);
    const elsewhere: StopRow = {...stop("elsewhere", 52, -1), stop_code: "ABA"};

    await m.write(
      [...coded(), elsewhere], [], {platform: "station"},
      {platform: true, station: true, elsewhere: true}, {}
    );
    await m.end();

    expect(stops.rows.map(s => s.stop_code)).to.deep.equal([null, null, null]);
  });

  it("keeps a stop code a station shares with its own platform", async () => {
    const {stops, merger: m} = merger(0);

    await m.write(coded(), [], {platform: "station"}, {platform: true, station: true}, {});
    await m.end();

    expect(stops.rows.map(s => s.stop_code)).to.deep.equal(["ABA", "ABA"]);
  });

  it("generates a walk transfer between two nearby stops, both ways", async () => {
    const {transfers, merger: m} = merger();
    // Roughly 750m apart at 54N.
    const a = stop("a", 54.0, -1.0);
    const b = stop("b", 54.0, -1.0115);

    await m.write([a, b], [], {}, {a: true, b: true}, {});

    const walks = transfers.rows.filter(t => t.transfer_type === TransferType.MinTime);

    expect(walks.length).to.equal(2);
    expect(walks[0].min_transfer_time).to.be.greaterThan(60);
    expect(new Set(walks.map(t => `${t.from_stop_id}${t.to_stop_id}`))).to.deep.equal(
      new Set(["ab", "ba"])
    );
  });

  it("does not duplicate a direction the feed already declared", async () => {
    const {transfers, merger: m} = merger();
    // The feed says a -> b but not b -> a. Generating the pair here would write
    // a second a -> b, and transfers.txt is not deduplicated on the way out.
    const declared: TransferRow = {
      from_stop_id: "a", to_stop_id: "b", transfer_type: TransferType.MinTime,
      min_transfer_time: 120
    };

    await m.write(
      [stop("a", 54.0, -1.0), stop("b", 54.0, -1.005)], [declared], {}, {a: true, b: true}, {}
    );

    const ab = transfers.rows.filter(t => t.from_stop_id === "a" && t.to_stop_id === "b");

    expect(ab.length).to.equal(1);
    expect(ab[0].min_transfer_time).to.equal(120);
  });

  it("generates no walk transfer between two distant stops", async () => {
    const {transfers, merger: m} = merger();

    await m.write(
      [stop("a", 54.0, -1.0), stop("b", 51.5, -0.1)], [], {}, {a: true, b: true}, {}
    );

    expect(transfers.rows).to.deep.equal([]);
  });

  it("measures a gap the same way a map would", async () => {
    const {transfers, merger: m} = merger();
    // 0.005 degrees of longitude at 54N is 327m. Passing the coordinates the
    // wrong way round, as this used to, gives 557m.
    await m.write(
      [stop("a", 54.0, -1.0), stop("b", 54.0, -1.005)], [], {}, {a: true, b: true}, {}
    );

    expect(transfers.rows[0].min_transfer_time).to.equal(328);
  });

  it("remaps the trips a coupling names", async () => {
    const {transfers, merger: m} = merger(0);
    const coupling: TransferRow = {
      from_stop_id: "s", to_stop_id: "s", from_trip_id: "old-a", to_trip_id: "old-b",
      transfer_type: TransferType.InSeat, min_transfer_time: null
    };

    await m.write([], [coupling], {}, {s: true}, {"old-a": "1", "old-b": "2"});

    expect(transfers.rows[0]).to.include({from_trip_id: "1", to_trip_id: "2"});
  });

  it("drops a coupling whose trip was dropped", async () => {
    const {transfers, merger: m} = merger(0);
    const coupling: TransferRow = {
      from_stop_id: "s", to_stop_id: "s", from_trip_id: "old-a", to_trip_id: "gone",
      transfer_type: TransferType.InSeat, min_transfer_time: null
    };

    await m.write([], [coupling], {}, {s: true}, {"old-a": "1"});

    expect(transfers.rows).to.deep.equal([]);
  });

  it("drops a transfer to a stop nothing calls at", async () => {
    const {transfers, merger: m} = merger(0);
    const transfer: TransferRow = {
      from_stop_id: "used", to_stop_id: "unused", transfer_type: TransferType.MinTime,
      min_transfer_time: 120
    };

    // Only the stops something calls at are published, so the other end of this
    // would be a reference to a row that is not in the feed.
    await m.write([], [transfer], {}, {used: true}, {});

    expect(transfers.rows).to.deep.equal([]);
  });

  /**
   * A transfer names whichever stop the feed named, and both the platform and
   * the station above it are published, so neither has to be moved.
   */
  it("leaves a transfer naming the platform at the platform", async () => {
    const {transfers, merger: m} = merger(0);
    const transfer: TransferRow = {
      from_stop_id: "platform", to_stop_id: "other", transfer_type: TransferType.MinTime,
      min_transfer_time: 120
    };

    await m.write([], [transfer], {platform: "station"}, {platform: true, other: true}, {});

    expect(transfers.rows[0].from_stop_id).to.equal("platform");
  });

  it("drops a transfer naming a stop that is not published", async () => {
    const {transfers, merger: m} = merger(0);
    const transfer: TransferRow = {
      from_stop_id: "nowhere", to_stop_id: "other", transfer_type: TransferType.MinTime,
      min_transfer_time: 120
    };

    await m.write([], [transfer], {}, {other: true}, {});

    expect(transfers.rows).to.deep.equal([]);
  });

  it("takes a stop_timezone from a later feed where the row written has none", async () => {
    const stops = collect<StopRow>();
    const keeping = new StopsAndTransfersMerger(stops, collect<TransferRow>(), new CheapRuler(54), 0, true);
    const zoned = (zone: string | null): StopRow => ({...stop("shared", 51.5, -0.1), stop_timezone: zone});

    for (const zone of [null, "Europe/London", "Europe/Paris"]) {
      await keeping.write([zoned(zone)], [], {}, {shared: true}, {});
    }

    await keeping.end();

    expect(stops.rows[0].stop_timezone).to.equal("Europe/London");
  });

});
