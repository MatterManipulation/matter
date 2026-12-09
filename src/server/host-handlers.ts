import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { identityOf } from "../contract/quark-identity.ts";
import { Connection } from "../door/connection.ts";
import { Connections } from "../door/connections.ts";
import { type Answers, declared } from "../door/dispatch.ts";
import type { Permissions } from "../home/permissions.ts";
import { AgentTools } from "../quark-host/agent-tools.ts";
import { searchAborted } from "../quark-host/failures.ts";
import { Gluons } from "../quark-host/gluon-hub.ts";
import { callStopped } from "../quark-host/process-calls.ts";
import { QuarkLogs } from "../quark-host/quark-log.ts";
import { QuarkStates } from "../quark-host/quark-states.ts";
import { Router } from "../quark-host/router.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import type { MethodCall } from "../sdk/desktop.ts";
import { failureOf, problemOf } from "../sdk/errors.ts";
import type { JsonValue } from "../sdk/json.ts";
import { QUARK_LOG_SHOWN } from "../sdk/log-entries.ts";
import { AgentSecrets } from "./agent-secrets.ts";
import { setAllowedAction } from "./allowed-actions.ts";
import type { Confirmations } from "./confirmations.ts";
import { Palettes, paletteOutcome, ToolNoLongerAvailable } from "./palette.ts";
import { wireMatterState } from "./wire-state.ts";

class QuarkRemovedOrReinstalled extends matterFailure<QuarkRemovedOrReinstalled>()(
  "QUARK_CHANGED",
  {
    message: "That quark was removed or installed again.",
    guidance: "Look for it again.",
  },
) {}
class QuarkChangedUnderSettings extends matterFailure<QuarkChangedUnderSettings>()(
  "QUARK_CHANGED",
  { message: "This quark changed. Open its settings again." },
) {}

/** The most a call's input, or a state's, may weigh as JSON; the host checks
 * each against what it declares. */
const SENT_MAX = 8_388_608;
const oversized = (sent: unknown) => JSON.stringify(sent ?? null).length > SENT_MAX;

/** A call's answer as the window reads it: its value, or why it failed; a
 * call the window cancels answers that it was stopped. */
const serviceReply = (call: unknown, send: Effect.Effect<JsonValue | undefined, Error>) =>
  Effect.suspend(() =>
    oversized(call)
      ? Effect.succeed(tooLarge())
      : send.pipe(
          Effect.map((value) => ({ ok: true as const, value })),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.succeed({ ok: false as const, error: failureOf(Cause.squash(cause)) }),
          ),
        ),
  );

/** The answer to a call or watch whose input is over `SENT_MAX`. */
const tooLarge = () => ({
  ok: false as const,
  error: failureOf(new Error("Invalid service request")),
});

/** An installed quark's own log, by its exact ID: never a path the window names. */
const ownLog = (quarkId: string) =>
  Effect.flatMap(QuarkStates, (states) =>
    Effect.flatMap(Ref.get(states.installed), (installed) =>
      installed.some((quark) => quark.manifest.id === quarkId)
        ? QuarkLogs
        : Effect.die(new Error("Unknown quark")),
    ),
  );

/** A palette entry run as the person runs it: a quark's method, or one of
 * its tools under its allowed action, as a call from the window is; refused
 * once the installation running it is another. */
const runPicked = (picked: Parameters<Palettes["Service"]["operation"]>[0]) =>
  Effect.gen(function* () {
    const states = yield* QuarkStates;
    const state = yield* SubscriptionRef.get(states.state);
    const { installation, run, target } = yield* (yield* Palettes).operation(
      picked,
      (installation) =>
        state.quarks.find((quark) => quark.installation === installation)?.status === "ready",
    );
    if (target.kind === "method") {
      yield* (yield* Router).call(
        picked.quark,
        {
          service: `${picked.quark}.${target.service}`,
          member: target.member,
          ...(target.input === undefined ? {} : { input: target.input }),
        },
        run,
      );
      return { ok: true as const };
    }
    const quark = (yield* Ref.get(states.installed)).find(
      (each) => each.installation === installation,
    );
    const operation = state.quarks
      .find((each) => each.installation === installation)
      ?.manifest.operations.find((tool) => tool.member === target.operation);
    if (!operation) return yield* Effect.fail(new ToolNoLongerAvailable());
    if (!quark) return yield* Effect.fail(new QuarkRemovedOrReinstalled());
    return paletteOutcome(
      yield* (yield* AgentTools).runTool(
        identityOf(quark),
        operation.name,
        target.input ?? {},
        undefined,
        undefined,
        undefined,
        run,
      ),
    );
  }).pipe(
    Effect.catch((error) => Effect.succeed({ ok: false as const, problem: problemOf(error) })),
  );

/**
 * What Matter's page asks of the quark host: its state, calls and
 * subscriptions to a quark (bound to the run the window saw), gluons, the
 * palette, the quarks on screen and its presence, an allowed action, a
 * setting's secret and a quark's own log.
 */
export function registerHostIpc({
  answer,
}: Answers<
  | QuarkStates
  | Router
  | Gluons
  | AgentTools
  | QuarkLogs
  | Palettes
  | Permissions
  | AgentSecrets
  | Confirmations
  | Connections
>) {
  answer("matter.state", () =>
    Effect.flatMap(QuarkStates, (states) =>
      Effect.map(SubscriptionRef.get(states.state), wireMatterState),
    ),
  );
  answer(
    "matter.call",
    (quarkId, { run, ...method }) =>
      Effect.flatMap(Router, (router) =>
        serviceReply(method, router.call(quarkId, method as MethodCall, run)),
      ),
    () => ({ ok: false as const, error: failureOf(callStopped(true)) }),
  );
  answer("matter.watch", (quarkId, service, member, watch, run, input) =>
    oversized(input)
      ? Effect.succeed(tooLarge())
      : Router.use((router) => router.watch(quarkId, service, member, watch, run, input)),
  );
  answer("matter.unwatch", (quarkId, watch) =>
    Router.use((router) => router.unwatch(quarkId, watch)),
  );
  answer(
    "matter.gluons.search",
    (quarkId, request) =>
      Gluons.use((gluons) => gluons.search(quarkId, request)).pipe(
        Effect.map((page) => ({ ok: true as const, page })),
        Effect.catch((error) => Effect.succeed({ ok: false as const, problem: problemOf(error) })),
      ),
    () => ({ ok: false as const, problem: problemOf(searchAborted()) }),
  );
  answer("matter.gluons.watch", (shown) => Gluons.use((gluons) => gluons.show(shown)));
  answer("matter.gluons.retry", (gluon) => Gluons.use((gluons) => gluons.retry(gluon)));
  answer("matter.palette.snapshot", () =>
    Palettes.use((palettes) => Effect.map(palettes.snapshot, (indexes) => [...indexes])),
  );
  // A run names an entry of the index the window read: what it runs is the index's.
  answer("matter.palette.run", runPicked);
  answer("matter.seen", (ids) => QuarkStates.use((states) => states.setSeen(ids)));
  // A client's page shown or focused, as it says: the person looking at it
  // is looking at Matter.
  answer("matter.presence", (presence) =>
    Effect.gen(function* () {
      const connection = yield* Connection;
      yield* (yield* Connections).said(Effect.sync(() => connection.report(presence)));
    }),
  );
  // Only this window changes an allowed action, and only as allowedActionRefusal lets it.
  answer("matter.setPermission", (installation, revision, id, allowed) =>
    declared(setAllowedAction(installation, revision, id, allowed)),
  );
  // A secret a quark's settings page asks for, by the identity it was opened
  // for: refused once that quark changed.
  answer("matter.requestSettingSecret", (identity, key) =>
    Effect.gen(function* () {
      const entry = (yield* Ref.get((yield* QuarkStates).installed)).find(
        (quark) =>
          quark.manifest.id === identity.id &&
          quark.installation === identity.installation &&
          quark.revision === identity.revision,
      );
      if (!entry) return yield* Effect.fail(new QuarkChangedUnderSettings());
      return yield* declared((yield* AgentSecrets).ask({ quark: entry.manifest.id, key }, {}));
    }),
  );
  answer("matter.matterLog.read", () => Effect.flatMap(QuarkLogs, (logs) => logs.matterTail));
  answer("matter.quarkLogs.read", (quarkId) =>
    Effect.flatMap(ownLog(quarkId), (logs) => logs.read(quarkId, QUARK_LOG_SHOWN)),
  );
  answer("matter.quarkLogs.write", (quarkId, line) =>
    Effect.flatMap(ownLog(quarkId), (logs) => logs.write(quarkId, "error", line, undefined)),
  );
}
