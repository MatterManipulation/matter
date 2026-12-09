import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { readStored, writeStored } from "./file.ts";
import type { HomeFiles } from "./home-files.ts";

const FILE = "update-feed.json";

/** `<home>/update-feed.json`: when Matter last read its update feed and
 * trusted it, or, before it ever did, when this home's first check ran. The
 * week a Matter waits before saying it can't check for updates is counted
 * from it (`check.ts`), so an install that slept through a change of release
 * keys still tells its person. */
export const updateFeedFile = (home: string) => join(home, FILE);

const updateFeedSchema = Schema.Struct({
  since: Schema.String.check(
    Schema.makeFilter((at) => Number.isFinite(Date.parse(at)) || "a time, as ISO 8601"),
  ),
});

/** The time the week is counted from, in milliseconds; none before the home's first check. */
export const readFeedSince = (home: string, files?: HomeFiles["Service"]) =>
  Effect.map(
    files ? files.read(FILE, updateFeedSchema) : readStored(updateFeedFile(home), updateFeedSchema),
    (record) => (record === undefined ? undefined : Date.parse(record.since)),
  );

/** Counts the week from `at`, in milliseconds. */
export const writeFeedSince = (home: string, at: number, files?: HomeFiles["Service"]) =>
  files
    ? files.write(FILE, updateFeedSchema, { since: new Date(at).toISOString() })
    : writeStored(updateFeedFile(home), updateFeedSchema, { since: new Date(at).toISOString() });
