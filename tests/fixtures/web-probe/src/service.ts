import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";

export const Probe = defineService("probe", {
  create: { output: Schema.String },
  cancel: { output: Schema.Void },
  dispatch: { output: Schema.Unknown },
  invalid: { output: Schema.Unknown },
  remember: { output: Schema.Void },
  stale: { output: Schema.Unknown },
  event: { output: Schema.Unknown },
});
export const HANDLE = "ab".repeat(16);
export const PROFILE = { id: "6f1c2a1e-6c5a-4a8e-9f3e-0d6c1d2b3a4f", kind: "persistent" } as const;
