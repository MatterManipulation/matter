import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";

export const Probe = defineService("probe", {
  entered: Schema.Struct({ value: Schema.Boolean }),
  hold: {
    input: { confirm: Schema.Boolean },
    output: Schema.String,
    permission: "ask",
  },
  release: {},
});
