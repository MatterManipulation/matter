import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";

export const views = defineViews({
  terminals: { title: "Terminals", params: Schema.Struct({}) },
  shell: { title: "Shell", params: Schema.Struct({ id: Schema.String }) },
  terminal: { title: "Terminal", gluon: { place: "shell" } },
});
