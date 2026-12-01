import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { KIT } from "../kit-version.ts";
import { jsonText, parseJson } from "./build-json.ts";
import { writing } from "./effects.ts";
import { QUARK_FILE } from "./source-manifest.ts";

/** Writes this kit into the quark.json of the copy in `folder`, after its
 * version, so each copy Matter makes is stamped with the kit that made it. */
export const fillKit = Effect.fn("fillKit")(function* (folder: string) {
  const file = join(folder, QUARK_FILE);
  const manifest = parseJson(yield* Effect.promise(() => readFile(file, "utf8")));
  const { id, title, version, kit: _kit, ...rest } = manifest;
  const filled = { id, title, version, kit: KIT, ...rest };
  yield* writing(() => writeFile(file, `${jsonText(filled, null, 2)}\n`));
});
