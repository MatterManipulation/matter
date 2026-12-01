import { fork } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { groupLeader, groupOf, type ProcessGroup } from "../../process-group.ts";
import { matterFailure } from "../coded-error.ts";
import { failureError } from "../errors.ts";
import type { DeclarationRequest } from "./declaration-reader.ts";
import { manifestObject } from "./manifest.ts";
import { stripObject } from "./strip-object.ts";

/** The declarations' read didn't end in time: `file` is the last module it
 * entered. */
class DeclarationTimeout extends matterFailure<DeclarationTimeout>()("QUARK_DECLARATION_TIMEOUT", {
  fields: { file: Schema.String, entry: Schema.String },
  message: "The quark took too long to describe what it offers.",
  guidance: "Ask your agent to fix the quark, then try again.",
  agentGuidance: ({ file, entry }) =>
    `Move work that waits into start, then build again.\nReading declarations from ${entry} took longer than ${READ_MS / 1000} s; last module entered: ${file}.`,
}) {}
class DeclarationAnswerInvalid extends matterFailure<DeclarationAnswerInvalid>()(
  "QUARK_DECLARATION_FAILED",
  {
    fields: { entry: Schema.String },
    message: "Matter couldn't read what the quark offers.",
    agentGuidance: ({ entry }) => `${entry}: the declaration reader sent an invalid answer.`,
    guidance: "Ask your agent to fix the quark, then try again.",
  },
) {}
/** The reader's process ended first: `ended` is its signal or exit code,
 * `output` what it printed. */
class DeclarationReaderExited extends matterFailure<DeclarationReaderExited>()(
  "QUARK_DECLARATION_FAILED",
  {
    fields: { entry: Schema.String, ended: Schema.String, output: Schema.String },
    unsent: ["ended", "output"],
    message: "The quark stopped before describing what it offers.",
    guidance: "Ask your agent to fix the quark, then try again.",
    agentGuidance: ({ entry, ended, output }) =>
      `Check what src/index.ts imports, then build again.\n${entry}: the declaration reader exited before answering (${ended}).${output ? `\n${output.trim()}` : ""}`,
  },
) {}

const result = stripObject(
  Schema.Struct({
    declarations: stripObject(
      manifestObject.mapFields(
        Struct.pick([
          "services",
          "settingRows",
          "commands",
          "forks",
          "exports",
          "optionalDependencies",
          "builtWith",
        ]),
      ),
    ),
    operations: manifestObject.fields.operations,
  }),
);
/** The declaration reader’s validated output, carried unchanged into the package. */
export type QuarkDeclarations = (typeof result.Type)["declarations"];

const message = Schema.Union([
  stripObject(Schema.Struct({ kind: Schema.Literal("reading"), file: Schema.String })),
  stripObject(Schema.Struct({ kind: Schema.Literal("read"), value: result })),
  stripObject(
    Schema.Struct({
      kind: Schema.Literal("failed"),
      error: stripObject(
        Schema.Struct({
          message: Schema.String,
          code: Schema.optional(Schema.String),
          guidance: Schema.optional(Schema.String),
          agentGuidance: Schema.optional(Schema.String),
          detail: Schema.optional(Schema.Unknown),
        }),
      ),
    }),
  ),
]);
export const READ_MS = 10_000;

/** The bundle waits for admission into its own process group before loading
 * any quark module. Success, failure and timeout all end that group whole. */
export async function readDeclarationBundle(
  bundle: string,
  entry: string,
  quarkId: string,
  { checkContracts = false }: { readonly checkContracts?: boolean } = {},
): Promise<typeof result.Type> {
  const kit = dirname(createRequire(import.meta.url).resolve("@matter/sdk/package.json"));
  const child = fork(join(kit, "dist/declaration-reader.mjs"), [], {
    ...groupLeader,
    execArgv: [],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  let group: ProcessGroup | undefined;
  let timer: NodeJS.Timeout | undefined;
  let reading = entry;
  let output = "";
  const collect = (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-8_000);
  };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  try {
    group = groupOf(child);
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new DeclarationTimeout({ file: reading, entry })), READ_MS);
      child.on("message", (value) => {
        const parsed = Schema.decodeUnknownResult(message, { onExcessProperty: "error" })(value);
        if (Result.isFailure(parsed)) {
          reject(new DeclarationAnswerInvalid({ entry }));
          return;
        }
        const answer = parsed.success;
        if (answer.kind === "reading") reading = answer.file;
        else if (answer.kind === "read") resolve(answer.value);
        else reject(failureError(answer.error));
      });
      child.once("error", reject);
      child.once("exit", (code, signal) =>
        reject(new DeclarationReaderExited({ entry, ended: String(signal ?? code), output })),
      );
      child.send({ bundle, quarkId, checkContracts } satisfies DeclarationRequest, (error) => {
        if (error) reject(error);
      });
    });
  } finally {
    clearTimeout(timer);
    try {
      if (group) await group.kill();
      else child.kill("SIGKILL");
      await exited;
    } finally {
      child.stdout?.destroy();
      child.stderr?.destroy();
    }
  }
}
