import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { DictationKeyChoice } from "../sdk/dictation.ts";
import { dictationKeySchema } from "../sdk/dictation-schema.ts";
import { HomeFiles } from "./home-files.ts";

const FILE = "dictation.json";
const formatSchema = Schema.Struct({ key: dictationKeySchema });

/** The dictation key the person chose; no file is the default, either Option. */
export const readDictationKey = HomeFiles.use((files) => files.read(FILE, formatSchema)).pipe(
  Effect.map((read): DictationKeyChoice => read?.key ?? "either"),
);

/** Writes the person's choice in the file's lane: closing the home waits for it. */
export const writeDictationKey = (key: DictationKeyChoice) =>
  HomeFiles.use((files) => files.write(FILE, formatSchema, { key }));

/** Where the speech model is kept. */
export const dictationFolder = (home: string) => join(home, "dictation");
