import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";

export const Documents = defineService("documents", {
  state: Schema.Struct({ archived: Schema.Boolean }),
  archive: {},
});
