import { defineService, defineSettings, Setting } from "@matter/sdk";
import * as Schema from "effect/Schema";
export const Docs = defineService("docs", {
  count: Schema.Struct({ value: Schema.Int }),
  add: { input: { title: Schema.String, repeat: Schema.optionalKey(Schema.Boolean) } },
  increment: {},
  clear: {},
  setKey: { input: { value: Schema.String } },
  useKey: { permission: "use-key" },
});

export const settings = defineSettings({
  token: Setting.secret({
    key: "token",
    title: "Access token",
    help: "Connect to the service",
    required: ["use-key"],
  }),
});
