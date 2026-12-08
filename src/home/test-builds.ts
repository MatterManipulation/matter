import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { failureAccount } from "../sdk/errors.ts";
import { readStored, writeStored } from "./file.ts";

/** `<home>/test-builds.json`: whether this Matter follows test builds and
 * allows explicit Git branch installs of official quarks, which a maintainer
 * turns on by hand and Settings → About's Leave test builds turns off. None,
 * or anything but `follow: true`, is Stable alone. */
export const testBuildsFile = (home: string) => join(home, "test-builds.json");

const testBuildsSchema = Schema.Struct({ follow: Schema.Boolean });

/** Whether this Matter follows test builds. A file that can't be read is
 * logged and read as Stable: a test build is never taken on a guess. */
export const readTestBuilds = (home: string): Effect.Effect<boolean> =>
  readStored(testBuildsFile(home), testBuildsSchema).pipe(
    Effect.map((record) => record?.follow === true),
    Effect.catch((failure) =>
      Effect.as(
        Effect.logWarning(`Matter reads test builds as off: ${failureAccount(failure)}`),
        false,
      ),
    ),
  );

/** Follows test builds, or stops. */
export const writeTestBuilds = (home: string, follow: boolean) =>
  writeStored(testBuildsFile(home), testBuildsSchema, { follow });
