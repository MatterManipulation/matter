import { callLine, defineQuark, implement, Person, Setup, State } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { Notes, Provider } from "./service.js";

export default defineQuark({
  services: [Notes],
  uses: [Provider.v1],
  start: Effect.gen(function* () {
    const provider = yield* Provider.v1;
    const log = yield* State.memory(Notes.log, { started: [], ran: [], described: [] });
    // Posting waits for an account, which this fixture never has.
    yield* Setup.needs([{ page: "account", label: "Add an account", holds: ["post"] }]);
    const started = (what: string) =>
      log.change((draft) => {
        draft.started.push(what);
      });
    const ran = (what: string) =>
      Effect.as(
        log.change((draft) => {
          draft.ran.push(what);
        }),
        what,
      );
    return [
      implement(
        Notes,
        {
          log,
          add: ({ title, token }) =>
            Effect.andThen(started(`add ${title}`), ran(`add ${title} ${token ?? ""}`.trim())),
          rename: ({ title }) => Effect.andThen(started(`rename ${title}`), ran(`rename ${title}`)),
          publish: ({ title }) =>
            Effect.gen(function* () {
              yield* started(`publish ${title}`);
              yield* Person.confirm({
                title: `Publish ${title}?`,
                rows: [],
                confirmLabel: "Publish",
              });
              return yield* ran(`publish ${title}`);
            }),
          share: ({ title }) => Effect.andThen(started(`share ${title}`), ran(`share ${title}`)),
          post: () => Effect.andThen(started("post"), ran("post")),
          relay: () =>
            Effect.gen(function* () {
              yield* started("relay");
              const counted = yield* Effect.result(provider.increment());
              return yield* ran(
                counted._tag === "Failure" ? `relay ${counted.failure.code}` : "relay counted",
              );
            }),
        },
        {
          describe: {
            add: ({ title }) =>
              Effect.as(
                log.change((draft) => {
                  draft.described.push(title);
                }),
                callLine`Add “${title}”`,
              ),
          },
        },
      ),
    ];
  }),
});
