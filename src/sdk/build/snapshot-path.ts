import { readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { jsonText, parseJson } from "./build-json.ts";

import { optional } from "./effects.ts";

/** The file a kit or development snapshot writes last, once it is complete,
 * saying which it is: `<home>/kit/<sha>` or `<home>/development/<key>`. */
export const SNAPSHOT_READY = "ready";
type Kind = "kit" | "development";
const ready = Schema.Struct({ snapshot: Schema.Literals(["kit", "development"]) });

export const readyFor = (snapshot: Kind) => jsonText({ snapshot });

/** Whether `folder` is a complete snapshot (of `kind`, when given), as its ready file says. */
export const isSnapshot = Effect.fn("isSnapshot")(function* (folder: string, kind?: Kind) {
  const text = yield* optional(
    () => readFile(join(folder, SNAPSHOT_READY), "utf8"),
    ["ENOENT", "ENOTDIR"],
  );
  if (!text) return false;

  const parsed = Schema.decodeUnknownResult(ready, { onExcessProperty: "error" })(parseJson(text));
  return Result.isSuccess(parsed) && (kind === undefined || parsed.success.snapshot === kind);
});

/** The snapshot holding `path` in its `node_modules`: never a folder of the
 * person's own, whatever it is called, since only Matter writes the ready file. */
export const snapshotOf = Effect.fn("snapshotOf")(function* (path: string) {
  for (let part = resolve(path); dirname(part) !== part; part = dirname(part))
    if (basename(part) === "node_modules" && (yield* isSnapshot(dirname(part))))
      return dirname(part);
  return undefined;
});

/** The home whose snapshot holds `packages` (`<snapshot>/node_modules`), two
 * folders up from it however the home was moved; none for packages no
 * snapshot holds, such as a checkout's. */
export const homeOf = Effect.fn("homeOf")(function* (packages: string) {
  const snapshot = dirname(resolve(packages));
  return (yield* isSnapshot(snapshot)) ? dirname(dirname(snapshot)) : undefined;
});
