import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";
export const Entry = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  note: Schema.String,
});
export const readingService = defineService("reading", {
  state: Schema.Struct({ entries: Schema.Array(Entry) }),
  open: { input: { id: Schema.String } },
});
