import { defineCommands } from "@matter/sdk";
import { defineQuark, implement, Palette, Secrets, Setup, State } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { views } from "../ui/views.js";
import { Docs, settings } from "./service.js";
export default defineQuark({
  services: [Docs],
  settings,
  commands: defineCommands({
    open: {
      title: "Open document",
      keys: [],
      open: { view: views.document, params: { id: "command" } },
    },
  }),
  start: Effect.gen(function* () {
    const count = yield* State.memory(Docs.count, { value: 0 });
    yield* Setup.needs([{ page: "connection", label: "Choose a connection", holds: ["use-key"] }]);
    return [
      implement(Docs, {
        count,
        add: Effect.fn(function* ({ title, repeat }) {
          const entry = {
            id: "document:1",
            title,
            kind: "Document",
            detail: "Folder one",
            target: Palette.open(views.document, { id: "1" }),
            actions: [
              {
                id: "increment",
                title: "Increment",
                target: Palette.run(Docs.increment, undefined),
              },
            ],
          };
          yield* Palette.publish(repeat ? [entry, entry] : [entry]);
        }),
        increment: Effect.fn(function* () {
          yield* count.set({ value: (yield* count.get).value + 1 });
        }),
        clear: Effect.fn(function* () {
          yield* Setup.needs([]);
        }),
        setKey: Effect.fn(function* ({ value }) {
          if (value) yield* Secrets.set("token", Redacted.make(value));
          else yield* Secrets.remove("token");
        }),
        useKey: Effect.fn(function* () {}),
        needMode: Effect.fn(function* () {
          yield* Setup.needs([{ setting: settings.mode, label: "Choose a mode" }]);
        }),
      }),
    ];
  }),
});
