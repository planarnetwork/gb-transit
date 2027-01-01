import * as fs from "fs";
import {deliverFeed} from "@gb-transit/gtfs-output";
import {convertTimezone, feedTimezone, sameTimezone} from "@gb-transit/gtfs-timezone";
import {FeedStream, GTFSZip, readMergeInput, streamOf, tripTimesOf} from "./FeedIndex";
import {GTFSOutputFactory} from "./GTFSOutputFactory";
import {extraColumns} from "./ExtraColumns";
import {declaredColumns, withheldColumns} from "./MergeFeed";

/**
 * Merges a list of input GTFS files into a single output file
 */
export class MergeCommand {

  constructor(
    private readonly outputFactory: GTFSOutputFactory,
    private readonly directory: string,
    private readonly shapes = true,
    private readonly timezone?: string
  ) {}

  /**
   * Iterate over the list of inputs loading and merging each one at a time.
   */
  public async run(
    inputs: string[],
    outputFile: string,
    filterDatesBefore?: string
  ): Promise<void> {
    // Every feed's columns before anything is written, because each file is
    // opened with its header and a column only the last feed has would
    // otherwise arrive too late to be in it.
    const extra = await extraColumns(inputs, declaredColumns(this.shapes), withheldColumns(this.shapes));

    for (const [file, columns] of Object.entries(extra)) {
      console.log(`Passing through ${file} ${columns.join(", ")}`);
    }

    const output = this.outputFactory.create(extra);
    const zones: string[] = [];

    for (const input of inputs) {
      console.log("Loading " + input);
      const gtfs = await readMergeInput(input, filterDatesBefore, extra);

      zones.push(...gtfs.agencies.map(agency => agency.agency_timezone).filter(Boolean));

      console.log("Processing " + input);
      await output.write(...await this.inTimezone(input, gtfs, streamOf(input, this.shapes, extra), filterDatesBefore));
    }

    await output.end();

    if (this.timezone === undefined) {
      warnOfMixedZones(zones);
    }

    console.log("Writing " + outputFile);

    await deliverFeed(this.directory, outputFile);
  }

  /**
   * The feed and its stop times as they would be had they been written in the zone asked for.
   */
  private async inTimezone(
    input: string,
    gtfs: GTFSZip,
    stream: FeedStream,
    since?: string
  ): Promise<[GTFSZip, FeedStream]> {
    const timezone = this.timezone;

    if (timezone === undefined) {
      return [gtfs, stream];
    }

    try {
      const source = feedTimezone(gtfs.agencies);

      if (sameTimezone(source, timezone)) {
        return [gtfs, stream];
      }

      console.log(`Converting ${input} from ${source} to ${timezone}`);

      const {feed, stopTimes, warnings} = convertTimezone(gtfs, {timezone, since, tripTimes: await tripTimesOf(input)});

      for (const warning of warnings) {
        console.warn(`${input}: ${warning}`);
      }

      return [feed, async (rows, betweenChunks) => {
        const writer = stopTimes(rows.stopTime);

        await stream({stopTime: row => writer.row(row), shape: rows.shape}, betweenChunks);
        writer.end();
      }];
    }
    catch (err) {
      throw new Error(`${input}: ${(err as Error).message}`, {cause: err});
    }
  }
}

/** Times are merged as written, which in a feed of more than one zone is right for only one. */
function warnOfMixedZones(zones: string[]): void {
  const distinct = zones.filter((zone, i) => zones.findIndex(other => isOneZone(zone, other)) === i);

  if (distinct.length > 1) {
    console.warn(
      `The feeds are in different time zones (${distinct.join(", ")}) and their times are merged as `
      + "written. Use --timezone <zone>, such as --timezone UTC, to write them all in one."
    );
  }
}

function isOneZone(a: string, b: string): boolean {
  try {
    return a === b || sameTimezone(a, b);
  }
  catch {
    // A zone nobody has heard of is only an error where times are converted
    return false;
  }
}
