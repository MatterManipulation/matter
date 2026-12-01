import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";

export const Probe = defineService("probe", {
  run: {
    input: {
      code: Schema.String,
      pty: Schema.Boolean,
      input: Schema.optionalKey(Schema.String),
      end: Schema.optionalKey(Schema.Boolean),
      cwd: Schema.optionalKey(Schema.String),
      env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
      cols: Schema.optionalKey(Schema.Finite),
    },
    output: Schema.Struct({ stdout: Schema.String, stderr: Schema.String, code: Schema.Finite }),
  },
  limit: { input: { count: Schema.Finite }, output: Schema.String },
  scoped: { input: { pty: Schema.Boolean }, output: Schema.Finite },
  /** Holds the program in the quark's run, after the call answers. */
  keep: { input: { pty: Schema.Boolean }, output: Schema.Finite },
  missing: {},
  /** Starts a file that is there and can't be executed. */
  unexecutable: {},
  /** The process ID its command says, and the one its program prints. */
  pid: { output: Schema.Struct({ told: Schema.Finite, own: Schema.Finite }) },
  stop: {
    input: { mode: Schema.Literals(["running", "reading", "exited", "twice"]) },
    output: Schema.Struct({ pid: Schema.Finite, alive: Schema.Boolean }),
  },
  held: Schema.Struct({ pid: Schema.Finite }),
  hold: { input: { pty: Schema.Boolean } },
  inherited: { output: Schema.String },
  crash: {},
  session: { input: { leftover: Schema.Boolean }, output: Schema.String },
});
