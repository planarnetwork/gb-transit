import {describe, it, expect, beforeEach, afterEach} from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {timetableFeeds} from "./FeedFiles";

let directory: string;

const give = (...names: string[]) => {
  for (const name of names) {
    fs.writeFileSync(path.join(directory, name), "");
  }

  return directory;
};

const names = (paths: string[]) => paths.map(p => path.basename(p));

beforeEach(() => directory = fs.mkdtempSync(path.join(os.tmpdir(), "feeds")));
afterEach(() => fs.rmSync(directory, {recursive: true, force: true}));

describe("timetableFeeds", () => {

  it("takes a file as given", () => {
    give("RJTTF918.ZIP");

    expect(names(timetableFeeds([path.join(directory, "RJTTF918.ZIP")]))).to.deep.equal(["RJTTF918.ZIP"]);
  });

  it("puts the refresh before its incrementals, which sorting by name does not", () => {
    // As text, RJTTC919 sorts before RJTTF918
    const dir = give("RJTTC920.ZIP", "RJTTF918.ZIP", "RJTTC919.ZIP");

    expect(names(timetableFeeds([dir]))).to.deep.equal(["RJTTF918.ZIP", "RJTTC919.ZIP", "RJTTC920.ZIP"]);
  });

  it("ignores the other feeds that live in the same directory", () => {
    const dir = give("RJTTF918.ZIP", "RJFAF847.ZIP", "RJFAC848.ZIP", "RJRG1057.ZIP", "nfm64.zip");

    expect(names(timetableFeeds([dir]))).to.deep.equal(["RJTTF918.ZIP"]);
  });

  it("ignores anything that is not a feed", () => {
    const dir = give("RJTTF918.ZIP", "RJTTF918.MCA", "notes.txt", "RJTT.ZIP", "RJTTX918.ZIP");

    expect(names(timetableFeeds([dir]))).to.deep.equal(["RJTTF918.ZIP"]);
  });

  it("accepts a lower case extension", () => {
    const dir = give("rjttf918.zip");

    expect(names(timetableFeeds([dir]))).to.deep.equal(["rjttf918.zip"]);
  });

  it("starts at the most recent refresh, because an earlier cycle is superseded", () => {
    const dir = give(
      "RJTTF918.ZIP", "RJTTC919.ZIP", "RJTTC920.ZIP",
      "RJTTF925.ZIP", "RJTTC926.ZIP"
    );

    expect(names(timetableFeeds([dir]))).to.deep.equal(["RJTTF925.ZIP", "RJTTC926.ZIP"]);
  });

  it("takes every incremental when the directory holds no refresh", () => {
    const dir = give("RJTTC919.ZIP", "RJTTC920.ZIP");

    expect(names(timetableFeeds([dir]))).to.deep.equal(["RJTTC919.ZIP", "RJTTC920.ZIP"]);
  });

  it("follows the sequence number past 999, where it starts again at 000", () => {
    const dir = give("RJTTF998.ZIP", "RJTTC999.ZIP", "RJTTC000.ZIP", "RJTTC001.ZIP");

    expect(names(timetableFeeds([dir])))
      .to.deep.equal(["RJTTF998.ZIP", "RJTTC999.ZIP", "RJTTC000.ZIP", "RJTTC001.ZIP"]);
  });

  it("starts at the refresh after the wrap, not the one before it", () => {
    const dir = give(
      "RJTTF932.ZIP", "RJTTC933.ZIP",
      "RJTTF995.ZIP", "RJTTC996.ZIP", "RJTTC999.ZIP",
      "RJTTF003.ZIP", "RJTTC004.ZIP",
      "RJTTF052.ZIP", "RJTTC053.ZIP", "RJTTC054.ZIP"
    );

    expect(names(timetableFeeds([dir]))).to.deep.equal(["RJTTF052.ZIP", "RJTTC053.ZIP", "RJTTC054.ZIP"]);
  });

  it("applies the incrementals either side of the wrap after their refresh", () => {
    const dir = give("RJTTF900.ZIP", "RJTTF997.ZIP", "RJTTC998.ZIP", "RJTTC999.ZIP", "RJTTC000.ZIP");

    expect(names(timetableFeeds([dir])))
      .to.deep.equal(["RJTTF997.ZIP", "RJTTC998.ZIP", "RJTTC999.ZIP", "RJTTC000.ZIP"]);
  });

  it("keeps the sources in the order they were given", () => {
    const dir = give("RJTTF918.ZIP", "RJTTC919.ZIP");

    expect(names(timetableFeeds([path.join(dir, "RJTTC919.ZIP"), dir])))
      .to.deep.equal(["RJTTC919.ZIP", "RJTTF918.ZIP", "RJTTC919.ZIP"]);
  });

  it("is empty when the directory holds no feed at all", () => {
    expect(timetableFeeds([give("notes.txt")])).to.deep.equal([]);
  });

  it("says which source does not exist", () => {
    expect(() => timetableFeeds([path.join(directory, "nope.zip")])).to.throw(/nope\.zip does not exist/);
  });

});

describe("timetableFeeds, on a file that is not a timetable feed", () => {

  it("refuses the fares feed rather than building an empty timetable", () => {
    give("RJFAF847.ZIP");

    expect(() => timetableFeeds([path.join(directory, "RJFAF847.ZIP")]))
      .to.throw(/is not a timetable feed/);
  });

  it("refuses anything else that happens to be a zip", () => {
    give("holiday-photos.zip");

    expect(() => timetableFeeds([path.join(directory, "holiday-photos.zip")]))
      .to.throw(/is not a timetable feed/);
  });

});
