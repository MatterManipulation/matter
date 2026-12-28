// What a hosted run's Matter gives the quark where the person and Matter's
// own parts would be: their answers to its cards, their agents, their pages,
// their secrets and windows. Each is answered as the test's options say and
// recorded for the test to read; no model runs and nothing is drawn.

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type { InstalledQuark } from "../home/registry.ts";
import { keyedListeners } from "../listeners.ts";
import type { StampedAgentsRequest } from "../quark-host/agents-broker.ts";
import { identityKey, type QuarkIdentity } from "../quark-host/identity.ts";
import {
  Confirmations,
  type HostPorts,
  LoopbackOffers,
  Notices,
  OwnAgents,
  PaletteSink,
  SecretRequests,
  WebPages,
  Windows,
} from "../quark-host/ports.ts";
import type { NativeSecretRequest } from "../quark-host/secret-broker.ts";
import type { Notification } from "../sdk/backend/services.ts";
import { checked } from "../sdk/build/effects.ts";
import { isCodedFailure } from "../sdk/coded-error.ts";
import { outcomeOfAnswer } from "../sdk/confirmations.ts";
import { GenerateUnavailable } from "../sdk/failures.ts";
import type { JsonValue } from "../sdk/json.ts";
import type { WebEvent, WebRequest } from "../sdk/web.ts";
import { type WindowReply, windowFailure } from "../sdk/windows.ts";
import type { Asked, PersonAnswer, RunQuarkOptions, ScriptedAgentMessage } from "./api.ts";
import { agentRequestOf, scriptedAgents } from "./scripted-agents.ts";

/** A test script's coded refusal stays coded at the host port. */
const scriptedEffect = <A, E>(effect: Effect.Effect<A, E>) =>
  effect.pipe(
    Effect.catch((error) => (isCodedFailure(error) ? Effect.fail(error) : Effect.die(error))),
  );

/** The person's cards. As Matter's queue does, one whose request ended
 * closes unanswered. */
function cards(answer: RunQuarkOptions["answer"]) {
  const asked: Asked[] = [];
  const confirmations = (
    permit: (
      identity: QuarkIdentity,
      permission: string,
      on: boolean,
    ) => Effect.Effect<boolean, Error>,
  ) =>
    Confirmations.of({
      ask: (identity, input, _caller, offer) =>
        Effect.sync(() => {
          const card = { input, answer: undefined as PersonAnswer | undefined };
          asked.push(card);
          // Its answer is kept only while the card is open: one whose request
          // ended closes unanswered, its answer never asked.
          const given = answer
            ? Effect.suspend(() => {
                const now = answer(card.input);
                return Effect.isEffect(now) ? now : Effect.succeed(now);
              }).pipe(
                Effect.map((decision) => {
                  card.answer = decision;
                  return (
                    outcomeOfAnswer(
                      input,
                      typeof decision === "string" ? { decision } : decision,
                    ) ?? {
                      decision: "timeout" as const,
                    }
                  );
                }),
                // As Matter's page answers its card turning an action on: on
                // at a yes, off at Keep off, while the card still stands and
                // the switch is still undecided.
                Effect.flatMap((outcome) => {
                  const { decision } = outcome;
                  if (!offer || (decision !== "confirmed" && decision !== "cancelled"))
                    return Effect.succeed(outcome);
                  return Effect.gen(function* () {
                    const begun = yield* Effect.result(offer.begin(decision));
                    if (begun._tag === "Failure" || begun.success === "ended")
                      return { decision: "timeout" as const };
                    const written = yield* permit(
                      identity,
                      offer.permission,
                      decision === "confirmed",
                    ).pipe(
                      Effect.onExit((exit) => offer.answered(Exit.isSuccess(exit) && exit.value)),
                    );
                    return written ? outcome : { decision: "timeout" as const };
                  });
                }),
                Effect.orDie,
              )
            : offer
              ? // With no answer given, nobody answers Matter's card turning
                // an action on, as a test that never asked its person expects.
                Effect.succeed({ decision: "timeout" as const })
              : Effect.never;
          // Matter's card turning an action on, with no answer given, is
          // put to nobody: the call answers at once, never as a task.
          return { waiting: !(offer && !answer), outcome: given };
        }),
    });
  return { asked, confirmations };
}

/** The quark's own agents and Matter's, scripted. */
function agents(options: RunQuarkOptions, quark: InstalledQuark) {
  const { id } = quark.manifest;
  const scripted = scriptedAgents({ ...options, installation: quark.installation });
  const { records } = scripted;
  const { opened } = scripted.agents;
  /** A message an agent was told is the test's script's to answer, if it has one. */
  const answered = (message: ScriptedAgentMessage | undefined) =>
    message && options.onAgentMessage
      ? scriptedEffect(options.onAgentMessage(message))
      : Effect.void;
  const requests = Effect.fn("scriptedAgents.request")(function* (
    identity: QuarkIdentity,
    request: StampedAgentsRequest,
  ) {
    if (identity.id !== id) throw new Error("Only the tested quark has scripted agents");
    const named = agentRequestOf(request);
    const waits = named && options.agentWaits?.(named);
    if (waits) yield* scriptedEffect(waits);
    if (request.op === "send") return yield* answered(yield* checked(() => scripted.told(request)));
    return yield* scripted.ask(request);
  });
  /** The record a scripted agent has now: the life of its key. */
  const recordOf = (key: string) => {
    const record = opened.some((agent) => agent.key === key) ? records.get(key) : undefined;
    if (!record) throw new Error(`No scripted agent ${key}`);
    return record;
  };
  const describeAgent = ({ installation, key }: { installation: string; key: string }) =>
    Effect.sync(() => {
      const agent = opened.find((agent) => agent.key === key);
      if (installation !== quark.installation || !agent)
        throw new Error(`No scripted agent ${key}`);
      return {
        record: recordOf(key),
        quark: { id, title: quark.manifest.title },
        name: agent.name,
        ...(agent.place ? { place: agent.place } : {}),
      };
    });
  const generate = options.generate;
  const ownAgents = OwnAgents.of({
    // No script is no agent to ask, as in a Matter where none is set up.
    generate: (_identity, request) =>
      generate ? generate(request) : Effect.fail(new GenerateUnavailable({ reason: "signed-out" })),
    request: requests,
    release: () => Effect.void,
    tell: (_from, to, text) =>
      checked(() => scripted.tell(to, text)).pipe(Effect.flatMap(answered)),
    connectorTools: () => Effect.succeed([]),
    callConnector: () => Effect.succeed(null),
    describe: describeAgent,
    access: () => Effect.succeed("asks" as const),
    engineOf: () => Effect.succeed(undefined),
    runsOn: () => Effect.succeed(undefined),
    modeOf: () => Effect.succeed("asks"),
    helperAccess: () => Effect.succeed(undefined),
    // Its agents' news, as the test writes their journals; none changes how it works.
    hear: (identity, heard) =>
      identity.id === id
        ? Effect.asVoid(
            Effect.acquireRelease(
              Effect.sync(() => scripted.hear(heard)),
              (stop) => Effect.sync(stop),
            ),
          )
        : Effect.void,
    changed: () => Effect.void,
    deleted: () => Effect.void,
  });
  return { agents: scripted.agents, recordOf, ownAgents };
}

/** The pages Matter would host: each surface made and released is recorded,
 * and a command dispatched to one is the test's to answer. */
function pages(answer: RunQuarkOptions["web"]) {
  const requests: WebRequest[] = [];
  const closed: string[] = [];
  const surfaces = new Map<string, string>();
  let made = 0;
  const close = (handle: string) => {
    if (surfaces.delete(handle)) closed.push(handle);
  };
  const request = Effect.fn("scriptedWeb.request")(function* (
    identity: QuarkIdentity,
    request: WebRequest,
    signal: AbortSignal,
  ) {
    requests.push(request);
    if (request.op === "create") {
      const handle = (++made).toString(16).padStart(32, "0");
      surfaces.set(handle, identity.installation);
      return handle;
    }
    if (request.op === "close") {
      close(request.handle);
      return undefined;
    }
    if (answer) return yield* scriptedEffect(answer(request, signal));
    if (request.op === "dispatch") throw new Error("Provide a scripted web response for dispatch");
    return undefined;
  });
  // What the test's Matter says happened to a surface reaches the run it is for.
  const events = keyedListeners<WebEvent>();
  // A process's surfaces close with the scope it opened them in.
  const web = WebPages.of({
    open: (identity, heard) =>
      Effect.as(
        Effect.andThen(
          events.heard(identityKey(identity), heard),
          Effect.addFinalizer(() =>
            Effect.sync(() => {
              for (const [handle, installation] of surfaces)
                if (installation === identity.installation) close(handle);
            }),
          ),
        ),
        {
          request: (asked: WebRequest) =>
            Effect.suspend(() => {
              const cancel = new AbortController();
              return request(identity, asked, cancel.signal).pipe(
                Effect.onInterrupt(() => Effect.sync(() => cancel.abort())),
              );
            }),
        },
      ),
  });
  const emitTo = (identity: QuarkIdentity, event: WebEvent) =>
    events.tell(identityKey(identity), event);
  return { requests, closed, web, emitTo };
}

/** The windows the quark opens for the person: recorded, as ones the shell
 * would open. */
function windowsOf(quark: InstalledQuark) {
  const { id, title } = quark.manifest;
  const opened: { view: string; props?: JsonValue }[] = [];
  const open = (request: import("../sdk/windows.ts").WindowRequest): WindowReply => {
    if (request.action !== "open" || request.quark !== id)
      return windowFailure("MATTER_NOT_VISIBLE", "A test's Matter has no windows.");
    opened.push({
      view: request.view ?? "",
      ...(request.params === undefined ? {} : { props: request.params as JsonValue }),
    });
    return {
      ok: true,
      window: {
        id: `test-${opened.length}`,
        quark: id,
        title,
        view: request.view ?? null,
        params: request.params,
        placement: request.placement ?? "center",
        focused: true,
        minimized: false,
        onScreen: true,
      },
    } as WindowReply;
  };
  return {
    opened,
    windows: Windows.of({ request: (request) => Effect.sync(() => open(request)) }),
  };
}

/** The person's secrets store, as a test's: by quark, for the test's life. */
function secretsOf(id: string, given: RunQuarkOptions["secrets"]) {
  const stores = new Map([[id, new Map(Object.entries(given ?? {}))]]);
  const answer = (quark: QuarkIdentity, request: NativeSecretRequest) => {
    const values = stores.get(quark.id) ?? new Map<string, string>();
    stores.set(quark.id, values);
    if (request.action === "get") return values.get(request.key) ?? null;
    if (request.action === "set") values.set(request.key, request.value);
    else values.delete(request.key);
    return undefined;
  };
  return SecretRequests.of({
    request: (quark, request) => Effect.sync(() => answer(quark, request)),
    // Nobody sets the quark's secrets from outside its own process here.
    hear: () => Effect.void,
  });
}

/** Everything a hosted run stands in for, for the quark under test: what the
 * host is given (`handlers`), what reached each (`record`), which the test
 * reads, and the life each scripted agent is in (`agentRecord`). They
 * outlive a restart, as the person does. */
export function standIns(options: RunQuarkOptions, quark: InstalledQuark) {
  const { id } = quark.manifest;
  const person = cards(options.answer);
  const scripted = agents(options, quark);
  const hosted = pages(options.web);
  const shell = windowsOf(quark);
  const notified: Notification[] = [];
  /** What the host is given: each stand-in as the port it stands in for. */
  const ports = (
    palette: PaletteSink["Service"],
    permit: (
      identity: QuarkIdentity,
      permission: string,
      on: boolean,
    ) => Effect.Effect<boolean, Error>,
  ): Context.Context<HostPorts> =>
    Context.empty().pipe(
      Context.add(Confirmations, person.confirmations(permit)),
      Context.add(SecretRequests, secretsOf(id, options.secrets)),
      Context.add(OwnAgents, scripted.ownAgents),
      Context.add(WebPages, hosted.web),
      Context.add(Windows, shell.windows),
      Context.add(PaletteSink, palette),
      Context.add(LoopbackOffers, {
        offer: () => Effect.void,
        offered: () => Effect.succeed(undefined),
      }),
      Context.add(Notices, {
        notify: (from, notification) =>
          Effect.sync(() => {
            if (from.id === id)
              notified.push({
                title: notification.title,
                ...(notification.body === undefined ? {} : { body: notification.body }),
                ...(notification.key === undefined ? {} : { key: notification.key }),
              });
            return "shown" as const;
          }),
      }),
    );
  return {
    ports,
    agentRecord: scripted.recordOf,
    /** What the test's Matter says happened to one of the quark's surfaces. */
    emitTo: hosted.emitTo,
    record: {
      asked: person.asked,
      notified,
      opened: shell.opened,
      agents: scripted.agents,
      web: { requests: hosted.requests, closed: hosted.closed },
    },
  };
}
