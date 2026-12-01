import { existsSync, readFileSync, watch } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defineQuark, implement, Person, Quark, State } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";
import { Broken, Notes, Probe } from "./service.js";

/** Until `file` is in `folder`: an outside signal, which no call carries. */
const until = (folder: string, file: string) =>
  Effect.callback<void>((resume) => {
    const watcher = watch(folder, () => {
      if (existsSync(join(folder, file))) resume(Effect.void);
    });
    if (existsSync(join(folder, file))) resume(Effect.void);
    return Effect.sync(() => watcher.close());
  });

export default defineQuark({
  services: [Probe, Notes],
  start: Effect.gen(function* () {
    const { dataDir } = yield* Quark;
    yield* Effect.promise(() => writeFile(join(dataDir, "starting"), ""));
    if (existsSync(join(dataDir, "hold-start"))) return yield* Effect.never;
    const state = yield* State.stored(Probe.state, {
      file: "probe.json",
      initial: { count: 0, entered: 0, left: 0, outside: "waiting", second: "waiting" },
    });
    const outside = Effect.gen(function* () {
      yield* until(dataDir, "ask");
      const request = {
        title: "Outside?",
        confirmLabel: "Allow",
        ...(existsSync(join(dataDir, "permission")) ? { permission: "count" as const } : {}),
      };
      const kindFile = join(dataDir, "request-kind");
      const kind = existsSync(kindFile) ? readFileSync(kindFile, "utf8") : "confirm";
      const sourceFile = join(dataDir, "input-source");
      const source = existsSync(sourceFile)
        ? { label: "Get a code", url: readFileSync(sourceFile, "utf8") }
        : undefined;
      const asked =
        kind === "ask"
          ? Quark.ask({ ...request, input: { label: "One-time code", secret: true, source } }).pipe(
              Effect.map((value) =>
                Redacted.value(value) === "one-time-code" ? "accepted" : "rejected",
              ),
            )
          : kind === "pick"
            ? Quark.pick({ ...request, alternative: { label: "Always allow" } })
            : Quark.confirm(request).pipe(Effect.as("confirmed"));
      return yield* asked.pipe(
        Effect.match({ onFailure: (error) => error._tag, onSuccess: (value) => value }),
      );
    });
    const outsideFiber = yield* Quark.background(
      outside.pipe(
        Effect.flatMap((result) =>
          state.change((draft) => {
            draft.outside = result;
          }),
        ),
      ),
    );
    const notes = yield* State.memory(Notes.state, { notes: ["kept"] });
    const list = yield* State.memory(Probe.list, { items: [] });
    const opened = yield* State.memory(Probe.opened, { ids: [] });
    const tally = yield* State.memory(Probe.tally, { opens: 0, closes: 0, alive: 0, peak: 0 });
    return [
      implement(Notes, { state: notes }),
      implement(Probe, {
        state,
        stopOutside: () => Fiber.interrupt(outsideFiber).pipe(Effect.asVoid),
        askSecond: () =>
          Quark.background(
            outside.pipe(
              Effect.flatMap((result) =>
                state.change((draft) => {
                  draft.second = result;
                }),
              ),
            ),
          ).pipe(Effect.asVoid),
        list,
        fill: ({ n }) =>
          list.set({
            items: Array.from({ length: n }, (_, at) => ({ id: `item-${at}`, count: 0 })),
          }),
        bump: ({ index }) =>
          list.change((draft) => {
            const item = draft.items[index];
            if (item) item.count += 1;
          }),
        opened,
        tally,
        watched: Effect.fn(function* ({ id }) {
          yield* Effect.acquireRelease(
            opened
              .change((draft) => void draft.ids.push(id))
              .pipe(
                Effect.andThen(
                  tally.change((draft) => {
                    draft.opens += 1;
                    draft.alive += 1;
                    draft.peak = Math.max(draft.peak, draft.alive);
                  }),
                ),
              ),
            () =>
              opened
                .change((draft) => void draft.ids.splice(draft.ids.indexOf(id), 1))
                .pipe(
                  Effect.andThen(
                    tally.change((draft) => {
                      draft.closes += 1;
                      draft.alive -= 1;
                    }),
                  ),
                ),
          );
          // A cleanup of its own that dies as it is let go: a bug.
          if (id === "dies-letting-go")
            yield* Effect.addFinalizer(() => Effect.die(new Error("It wouldn't let go")));
          const { opens } = yield* tally.get;
          return {
            state: yield* State.memory(Probe.watched, { id, generation: opens }),
            work: id === "broken" ? Effect.fail(new Broken()) : Effect.never,
          };
        }),
        positive: () => Effect.succeed(-1),
        later: ({ days }) => Effect.succeed(new Date(days * 86_400_000)),
        // `state.get` is the host's making, of the host's copy of Effect.
        oneEffect: () =>
          Effect.sync(
            () => Object.getPrototypeOf(state.get) === Object.getPrototypeOf(Effect.sync(() => 0)),
          ),
        confirmThenCount: Effect.fn("Probe.confirmThenCount")(function* () {
          yield* Person.confirm({ title: "Count one?", confirmLabel: "Count" });
          yield* state.change((draft) => {
            draft.count += 1;
          });
          return (yield* state.get).count;
        }),
        stubborn: Effect.fn("Probe.stubborn")(function* () {
          yield* state.change((draft) => {
            draft.entered += 1;
          });
          // Its cancellation takes effect only once both are done.
          yield* until(dataDir, "open").pipe(
            Effect.andThen(
              state.change((draft) => {
                draft.left += 1;
              }),
            ),
            Effect.uninterruptible,
          );
        }),
      }),
    ];
  }),
});
