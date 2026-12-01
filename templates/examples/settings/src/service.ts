import { CodedError, defineService, defineSettings, Setting } from "@matter/sdk";
import * as Schema from "effect/Schema";

export const settings = defineSettings({
  reply: Setting.text({
    title: "Reply text",
    help: "What this example service answers.",
    default: "The service answered.",
    maxLength: 500,
  }),
  key: Setting.secret({
    title: "Service key",
    help: "The key from the service dashboard.",
    key: "key",
    required: ["use-key"],
  }),
});

export class NoKey extends CodedError<NoKey>()("NO_KEY", {
  message: "The service needs its key.",
  guidance: "Set the service key on this quark's Settings tab.",
}) {}

export const Keyed = defineService("keyed", {
  /** Whether a key is saved: never the key itself. */
  state: Schema.Struct({ hasKey: Schema.Boolean }),
  forgetKey: {},
  request: {
    output: Schema.String,
    errors: [NoKey],
    permission: "use-key",
    tool: {
      title: "Call the service",
      description: "Calls the service with its saved key and answers its response.",
    },
  },
});
