import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { identityOf } from "../contract/quark-identity.ts";
import type { InstalledQuark } from "../home/registry.ts";
import { declaredMethod } from "../sdk/build/manifest.ts";
import { isCodedFailure, matterFailure } from "../sdk/coded-error.ts";
import type { QuarkManifest } from "../sdk/contracts.ts";
import { problemText } from "../sdk/errors.ts";
import { MATTER_AGENT_NOTES_PER_MINUTE } from "../sdk/notifications.ts";
import type { PaletteEntry, PaletteSearch, PaletteTarget } from "../sdk/palette.ts";
import type { QuarkPlace } from "../sdk/places.ts";
import { refusal } from "../sdk/problems.ts";
import { setupProblem } from "../sdk/setup.ts";
import { viewsOf } from "../sdk/views.ts";
import { reachableAt } from "./agent-address.ts";
import { Gluons } from "./gluon-hub.ts";
import type { JsonCheck } from "./json-check.ts";
import { Notices, OwnAgents, PaletteSink, unthrown, Windows } from "./ports.ts";
import type { QuarkProcess, QuarkProcessEvents } from "./process-handle.ts";
import { QuarkLogs } from "./quark-log.ts";
import type { Slot } from "./quark-slot.ts";
import { QuarkStates } from "./quark-states.ts";
import { Router } from "./router.ts";
import { SetupNeeds } from "./setup-needs.ts";

// What a quark's own events are refused with. `problem` is what is wrong
// with what it gave, as its sentence says it.
class NotificationPlaceInvalid extends matterFailure<NotificationPlaceInvalid>()("INVALID_INPUT", {
  fields: { problem: Schema.String },
  unsent: ["problem"],
  message: "The notification couldn't open that part of the quark.",
  guidance: "Ask your agent to check the request.",
  agentGuidance: ({ problem }) => `Give a place declared by this quark's views.\n${problem}`,
}) {}
/** `who` the notes are for, as the sentence names it; `wait`, the seconds
 * until the next one can go. */
class AgentNotesLimit extends matterFailure<AgentNotesLimit>()("AGENT_NOTES_LIMIT", {
  fields: { who: Schema.String, wait: Schema.Number },
  unsent: ["who", "wait"],
  message: ({ who }) =>
    `${who} takes at most ${MATTER_AGENT_NOTES_PER_MINUTE} notes a minute from a quark.`,
  guidance: ({ wait }) => `Send it again in ${wait} s, or show the person what waits.`,
}) {}
class ViewUnknown extends matterFailure<ViewUnknown>()("UNKNOWN_VIEW", {
  fields: { problem: Schema.String },
  unsent: ["problem"],
  message: ({ problem }) => `${problem}.`,
  guidance: "Open one of the views its quark.json declares.",
}) {}
class ParamsInvalid extends matterFailure<ParamsInvalid>()("INVALID_PARAMS", {
  fields: { view: Schema.String, problem: Schema.String },
  unsent: ["view", "problem"],
  message: "The window couldn't open with those details.",
  guidance: "Ask your agent to check the request.",
  agentGuidance: ({ view, problem }) =>
    `Give the params in the view's own shape.\nThese params don't fit ${view}: ${problem}.`,
}) {}
class NoWindowHere extends matterFailure<NoWindowHere>()("NO_WINDOW", {
  fields: { title: Schema.String },
  unsent: ["title"],
  message: ({ title }) => `${title} has no window to open here.`,
  guidance: "Open it only in Matter's app, from a quark with a window.",
}) {}

const MINUTE_MS = 60_000;

/** When each quark last told each agent something, within the last minute:
 * `<quark>\0<address>` -> the times. */
export type AgentNotes = Ref.Ref<ReadonlyMap<string, readonly number[]>>;

/**
 * What a run's process asks of the host, as its events: its calls and
 * follows of its providers go through the router; its log, palette, setup,
 * notifications, notes and windows are checked against its running package
 * first. `self` is the process once it is open: nothing it sends comes
 * before. Only the process starting or running in its slot is heard on what
 * it shows (`palette`, `setup`).
 */
export const makeRunEvents = Effect.gen(function* () {
  const router = yield* Router;
  const states = yield* QuarkStates;
  const logs = yield* QuarkLogs;
  const setupNeeds = yield* SetupNeeds;
  const gluons = yield* Gluons;
  const palettes = yield* PaletteSink;
  const notices = yield* Notices;
  const windows = yield* Windows;
  const agents = yield* OwnAgents;
  return (
    slot: Slot,
    quark: InstalledQuark,
    self: Deferred.Deferred<QuarkProcess>,
    inputs: JsonCheck,
    notes: AgentNotes,
  ): QuarkProcessEvents => {
    const { id } = quark.manifest;
    const { manifest } = quark;
    /** Whether the process is the one starting or running in its slot. */
    const current = Effect.gen(function* () {
      const phase = yield* SubscriptionRef.get(slot.phase);
      const process = yield* Deferred.await(self);
      return (phase.kind === "starting" || phase.kind === "ready") && phase.process === process;
    });
    const warn = (message: string) => logs.write(id, "warn", message, undefined);
    return {
      use: (request: Parameters<QuarkProcessEvents["use"]>[0]) =>
        Effect.flatMap(Deferred.await(self), (process) => router.use(process, request)),
      follow: (request, frame) =>
        Effect.flatMap(Deferred.await(self), (process) => router.follow(process, request, frame)),
      log: (level, message, fields) => logs.write(id, level, message, fields),
      callsFull: (line) => logs.known(id, line),
      commandFailed: (error) => logs.failure(id, error),
      // A palette index goes on whole once every place it names is one of
      // its views with params that fit, and every operation one of its tools
      // with input that fits; otherwise it is dropped, and its log says why.
      palette: (entries, search) =>
        Effect.gen(function* () {
          if (!(yield* current)) return;
          const problem = paletteProblem(manifest, entries, inputs, search);
          if (problem) return yield* warn(`Its palette index was dropped: ${problem}.`);
          // Its run is the process's: started is what the phase says.
          const run = (yield* states.raw).quarks.find((each) => each.manifest.id === id)?.run;
          if (typeof run !== "number") return;
          yield* palettes.published(identityOf(quark), run, entries, search);
        }),
      // What it still needs set up is kept on its descriptor while it is the
      // one starting or running, and goes with it. Needs that name what its
      // package doesn't declare are dropped, and its log says why.
      setup: (needs) =>
        Effect.gen(function* () {
          if (!(yield* current)) return;
          const problem = setupProblem(needs, manifest);
          if (problem) return yield* warn(`Its setup was dropped: ${problem}.`);
          const setup = needs.length ? needs : undefined;
          // The same needs again change nothing anyone shows, so nothing is published.
          const shown = (yield* states.raw).quarks.find((each) => each.manifest.id === id)?.setup;
          // Two setups, plain data, compared by value: they stringify.
          // @effect-diagnostics-next-line globalJsonInEffect:off
          if (JSON.stringify(shown) === JSON.stringify(setup)) return;
          yield* setupNeeds.patch(id, { setup });
        }),
      // A notification goes on once its place is one the running package's
      // views take; one that isn't is dropped, and its log says why.
      notify: (notification) =>
        Effect.gen(function* () {
          const place = notification.place;
          const problem = place && placeProblem(manifest, place, inputs)?.problem;
          if (problem) {
            yield* warn(`A notification was dropped: ${problem}.`);
            return yield* Effect.fail(new NotificationPlaceInvalid({ problem }) as Error);
          }
          return yield* Effect.mapError(notices.notify(identityOf(quark), notification), (error) =>
            asError(unthrown(error)),
          );
        }),
      // What it tells an agent goes on within its rate for that agent; past
      // it, it is refused, saying when the next can go, so the quark shows the person.
      tellAgent: (address, text) =>
        Effect.gen(function* () {
          // An address no agent can be told at (an agent outside Matter's) is refused with its code.
          const to = yield* Effect.try(() => reachableAt(address)).pipe(
            Effect.mapError(({ cause }) => cause as Error),
          );
          const key = `${id}\0${address}`;
          const now = yield* Clock.currentTimeMillis;
          const recent = ((yield* Ref.get(notes)).get(key) ?? []).filter(
            (at) => now - at < MINUTE_MS,
          );
          const [oldest] = recent;
          if (recent.length >= MATTER_AGENT_NOTES_PER_MINUTE && oldest !== undefined) {
            return yield* Effect.fail(
              new AgentNotesLimit({
                who: to.kind === "matter" ? "Matter's agent" : "An agent",
                wait: Math.ceil((oldest + MINUTE_MS - now) / 1000),
              }) as Error,
            );
          }
          // Counted once it is asked, as it was: a refused note still counts.
          yield* Ref.update(notes, (all) => new Map(all).set(key, [...recent, now]));
          yield* Effect.mapError(agents.tell({ id, title: manifest.title }, to, text), (error) =>
            asError(unthrown(error)),
          );
        }),
      // Its own window at one of its places, as the person's or an agent's
      // open does: the place checked against the running package first.
      open: (place, focus) =>
        Effect.gen(function* () {
          const wrong = placeProblem(manifest, place, inputs);
          if (wrong?.kind === "view")
            return yield* Effect.fail(new ViewUnknown({ problem: wrong.problem }) as Error);
          if (wrong)
            return yield* Effect.fail(
              new ParamsInvalid({ view: place.view, problem: wrong.problem }) as Error,
            );
          const noWindow = () => new NoWindowHere({ title: manifest.title });
          if (!manifest.window) return yield* Effect.fail(noWindow() as Error);
          const reply = yield* windows
            .request({
              action: "open",
              quark: manifest.id,
              view: place.view,
              params: place.params ?? {},
              ...(focus ? { focus: true } : {}),
            })
            .pipe(
              Effect.mapError((error) => {
                const raised = unthrown(error);
                return asError(
                  isCodedFailure(raised) && raised.code === "NO_WINDOW" ? noWindow() : raised,
                );
              }),
            );
          if (!reply.ok) return yield* Effect.fail(refusal(reply) as Error);
        }),
      gluonRef: (request) => gluons.ref(quark, request),
      gluonChanged: (kind, item) =>
        gluons.changed({ id, installation: quark.installation }, kind, item),
    };
  };
});

const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

/** `manifest`'s view `name`, its own only: a name such as "constructor" is no view of any quark. */
function ownView(manifest: QuarkManifest, name: string) {
  const views = viewsOf(manifest);
  return Object.hasOwn(views, name) ? views[name] : undefined;
}

/** Why `place` isn't one of the running package's places, if it isn't:
 * `view` when it names no view of it, `params` when the view's schema refuses them. */
function placeProblem(
  manifest: QuarkManifest,
  place: QuarkPlace,
  inputs: Pick<JsonCheck, "problem">,
): { kind: "view" | "params"; problem: string } | undefined {
  const view = ownView(manifest, place.view);
  if (!view)
    return {
      kind: "view",
      problem: `${manifest.title} has no view ${place.view}`,
    };
  try {
    const problem = inputs.problem(view.params, place.params ?? {}, "params");
    return problem ? { kind: "params", problem } : undefined;
  } catch (error) {
    // A view schema that doesn't compile is its package's fault, never main's end.
    return {
      kind: "params",
      problem: `its view ${place.view} has a schema Matter can't read (${error instanceof Error ? error.message : String(error)})`,
    };
  }
}

/** What doesn't fit the running package in a palette index: the first
 * place that is no view of its, or whose params don't fit, or operation that
 * is no tool of its, or whose input doesn't fit. */
export function paletteProblem(
  manifest: QuarkManifest,
  entries: readonly PaletteEntry[],
  inputs: Pick<JsonCheck, "problem">,
  search?: PaletteSearch,
): string | undefined {
  if (search) {
    const view = ownView(manifest, search.view);
    if (!view) return `its search opens ${search.view}, which is no view of ${manifest.title}`;
    try {
      const problem = inputs.problem(view.params, { [search.param]: "query" }, "params");
      if (problem)
        return `its search's view ${search.view} doesn't take a query as ${search.param}: ${problem}`;
    } catch (error) {
      return `its search names a schema Matter can't read (${problemText(error)})`;
    }
  }
  const check = (target: PaletteTarget, where: string): string | undefined => {
    try {
      if (target.kind === "place") {
        const view = ownView(manifest, target.view);
        if (!view) return `${where} opens ${target.view}, which is no view of ${manifest.title}`;
        const problem = inputs.problem(view.params, target.params ?? {}, "params");
        return problem && `${where}'s params don't fit ${target.view}: ${problem}`;
      }
      if (target.kind === "method") {
        const method = declaredMethod(manifest, `${manifest.id}.${target.service}`, target.member);
        if (!method)
          return `${where} names an undeclared method ${target.service}.${target.member}`;
        return inputs.problem(method.input, target.input ?? {}, "input");
      }
      // Palette targets name the declared member, not an encoded wire name.
      const operation = manifest.operations.find((entry) => entry.member === target.operation);
      if (!operation)
        return `${where} runs ${target.operation}, which is no tool of ${manifest.title}`;
      const problem = inputs.problem(operation.inputSchema, target.input ?? {}, "input");
      return problem && `${where}'s input doesn't fit ${target.operation}: ${problem}`;
    } catch (error) {
      return `${where} names a schema Matter can't read (${problemText(error)})`;
    }
  };
  for (const entry of entries) {
    const problem =
      check(entry.target, `"${entry.title}"`) ??
      entry.actions?.reduce<string | undefined>(
        (found, action) => found ?? check(action.target, `"${entry.title}" → "${action.title}"`),
        undefined,
      );
    if (problem) return problem;
  }
  return undefined;
}
