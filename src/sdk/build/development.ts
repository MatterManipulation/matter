import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { syncFolder, writeWhole } from "../files.ts";
import type { Problem } from "../problems.ts";
import { jsonText, parseJson } from "./build-json.ts";
import { decodeBuildSchema } from "./schema-issues.ts";

const problemFields = {
  code: Schema.optional(Schema.String),
  message: Schema.String,
  guidance: Schema.optional(Schema.String),
  agentGuidance: Schema.optional(Schema.String),
  report: Schema.optional(Schema.String),
} satisfies Record<keyof Problem, Schema.Constraint>;
const problemSchema = Schema.Struct(problemFields) satisfies Schema.Codec<Problem>;

/** The workshop owns this selection; commands capture it once. */
const selection = Schema.Union([
  Schema.Struct({ kit: Schema.String, packages: Schema.String }),
  Schema.Struct({
    problem: problemSchema,
  }),
]);
type Development = typeof selection.Type;

import { optional } from "./effects.ts";

export const readDevelopment = Effect.fn("readDevelopment")(function* (home: string) {
  const text = yield* optional(() => readFile(join(home, "development.json"), "utf8"));

  return text === undefined ? undefined : decodeBuildSchema(selection, parseJson(text));
});

export const writeDevelopment = Effect.fn("writeDevelopment")(function* (
  home: string,
  value: Development,
) {
  yield* writeWhole(join(home, "development.json"), jsonText(decodeBuildSchema(selection, value)), {
    sync: true,
  }).pipe(
    Effect.andThen(syncFolder(home)),
    Effect.catchTag("FileError", ({ cause }) => Effect.die(cause)),
  );
});
