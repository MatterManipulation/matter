import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { readStored, writeStored } from "./file.ts";
import type { HomeFiles } from "./home-files.ts";

// The newest official marketplace listing this Matter accepted, by the
// `issued` its signers stamped on it: a listing signed earlier is refused,
// so whoever holds the site can't serve an older one. A first use has none,
// and the first listing that verifies sets it. It sits at the home's top,
// out of the caches, so clearing them keeps it.

const FILE = "marketplace-listing.json";

const formatSchema = Schema.Struct({
  issued: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

/** The `issued` of the newest listing accepted, or none yet. */
export const loadListingFloor = (home: string, files?: HomeFiles["Service"]) =>
  Effect.map(
    files ? files.read(FILE, formatSchema) : readStored(join(home, FILE), formatSchema),
    (stored) => stored?.issued,
  );

export const saveListingFloor = (home: string, issued: number, files?: HomeFiles["Service"]) =>
  files
    ? files.write(FILE, formatSchema, { issued })
    : writeStored(join(home, FILE), formatSchema, { issued });
