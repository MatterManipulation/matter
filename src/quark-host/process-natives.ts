import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type { QuarkIdentity } from "../contract/quark-identity.ts";
import type { InstalledQuark } from "../home/registry.ts";
import { type CodedFailure, matterFailure } from "../sdk/coded-error.ts";
import type { ConfirmationOutcome } from "../sdk/confirmations.js";
import { confirmationInputSchema } from "../sdk/confirmations-schema.ts";
import type { WireFailure } from "../sdk/errors.ts";
import { failureOf, issuesText } from "../sdk/errors.ts";
import type { GluonRef } from "../sdk/gluons.ts";
import type { LiveFrame } from "../sdk/live-frame.ts";
import type { LogLevel } from "../sdk/log-entries.ts";
import type { NotificationOutcome, QuarkNotification } from "../sdk/notifications.ts";
import { agentNoteSchema, notificationSchema } from "../sdk/notifications-schema.ts";
import type { PaletteEntry, PaletteSearch } from "../sdk/palette.ts";
import type { QuarkPlace } from "../sdk/places.ts";
import { placeSchema } from "../sdk/places-schema.ts";
import type { SaidNeed } from "../sdk/setup.ts";
import { webRequestSchema } from "../sdk/web-schema.ts";
import { agentsRequestOf, NoCallingAgent, stampedRequest } from "./agents-broker.ts";
import type { CommandBroker } from "./command-broker.ts";
import { commandFailure, commandRequest } from "./command-protocol.ts";
import {
  AgentsUnreachable,
  Confirmations,
  LoopbackOffers,
  OwnAgents,
  type ProcessPages,
  wireOf,
} from "./ports.ts";
import { invalid, type makeCalls } from "./process-calls.ts";
import { type GluonRefRequest, openOutsideCall, type UseRequest } from "./process-protocol.ts";
import type { processSecrets } from "./process-secrets.ts";
import { type Failure, type FrameEvent, NativeRpcs } from "./rpc.ts";
import { secretFailure, secretRequest } from "./secret-broker.ts";

/** What the quark's process tells the host, and asks of it. Until the host
 * lane's ports, these are the host's own callbacks. */
export interface QuarkProcessEvents {
  palette(entries: readonly PaletteEntry[], search?: PaletteSearch): Effect.Effect<void>;
  setup(needs: SaidNeed[]): Effect.Effect<void>;
  /** A call this quark makes to one of its providers: answers its value, or
   * fails with a code; interrupting it ends it. */
  use(request: UseRequest): Effect.Effect<unknown, Error>;
  /** Follows a provider's state member for this quark: each frame, from the
   * snapshot on, until the scope ends; fails with why it was lost. */
  follow(
    request: Omit<UseRequest, "input" | "during">,
    frame: (frame: LiveFrame) => void,
  ): Effect.Effect<never, Error, Scope.Scope>;
  /** An entry for the quark's own log. */
  log(level: LogLevel, message: string, fields: string | undefined): Effect.Effect<void>;
  /** Matter's own call-capacity trace; a quark cannot flood it out of its log. */
  callsFull(line: string): Effect.Effect<void>;
  /** Main's failure must survive even when the quark floods its own log. */
  commandFailed(error: WireFailure): Effect.Effect<void>;
  /** A notification the quark sent for the person. */
  notify(notification: QuarkNotification): Effect.Effect<NotificationOutcome, Error>;
  /** What the quark tells the agent at `address`, Matter's or one a call
   * brought: succeeds once Matter has it, or fails with a code. */
  tellAgent(address: string, text: string): Effect.Effect<void, Error>;
  /** Opens the quark's own window at `place`, moving the person's focus there
   * when `focus`. Succeeds once it shows it, or fails with a code;
   * interrupting it opens nothing more. */
  open(place: QuarkPlace, focus: boolean): Effect.Effect<void, Error>;
  /** One of the quark's own items changed, or with no ID any of `kind` may have. */
  gluonChanged(kind: string, id?: string): Effect.Effect<void>;
  /** The reference to `id` of `kind` of `provider`, reached by the contract
   * route `service` this quark uses: as its owner describes it now, stamped
   * with whose it is, or fails with a code. */
  gluonRef(request: GluonRefRequest): Effect.Effect<GluonRef, Error>;
}

/** Why `permission` refuses a quark's own card now, before it and at yes:
 * the host's check of the person's allowed actions. */
export type ConfirmationRefusal = (permission: string) => CodedFailure | undefined;

/** A web request its call's end stopped on its way. A page being made may
 * have been made by then; anything else may have done part of what it asked.
 * Only a request refused before it went says nothing ran. */
class PageMakingStopped extends matterFailure<PageMakingStopped>()("ABORTED", {
  message: "The call ended while the page was being made.",
  guidance: "Its page may have been made: check the quark's pages before making it again.",
}) {}
class WebRequestStopped extends matterFailure<WebRequestStopped>()("ABORTED", {
  message: "The call was stopped.",
}) {}
const stoppedOnItsWay = (request: { readonly op: string }) =>
  request.op === "create" ? new PageMakingStopped() : new WebRequestStopped();

class QuarkStopping extends matterFailure<QuarkStopping>()("QUARK_STOPPING", {
  message: "The quark is stopping.",
}) {}
/** A web request made in a call the host no longer has. */
class WebCallEnded extends matterFailure<WebCallEnded>()("ABORTED", {
  fields: { mayHaveRun: Schema.Boolean },
  message: "The call it was made in has ended.",
  guidance: "Nothing was done.",
}) {}

/** A host event's failure, as it crosses to the quark. */
const crossing = (error: unknown) => failureOf(error) as Failure;

const refuse = (error: Error) => Effect.fail(failureOf(error) as Failure);

/** A quark's requests of its commands, as main answers them from its broker:
 * the quark's process's, and `startQuark`'s over the same broker. */
export const commandNatives = (commands: Effect.Effect<CommandBroker>) => ({
  Command({ request }: { request: unknown }) {
    const parsed = Schema.decodeUnknownResult(commandRequest, { onExcessProperty: "error" })(
      request,
    );
    if (Result.isFailure(parsed))
      return refuse(commandFailure("COMMAND_INVALID_REQUEST", "The command request is invalid."));
    return commands.pipe(
      Effect.flatMap((broker) => broker.receive(parsed.success)),
      Effect.map((value) => ({ value })),
      Effect.mapError((error) => failureOf(error) as Failure),
    );
  },
  CommandExit({ command }: { command: string }) {
    return commands.pipe(
      Effect.flatMap((broker) => broker.exited(command)),
      Effect.mapError((error) => failureOf(error) as Failure),
    );
  },
});

/** A value the handler answered, as the RPC carries it. */
const answered = (value: unknown) => (value === undefined ? {} : { value });

/** How a request held in a `FiberMap` came out: one stopped by name or by
 * the process's end answers `stopped`. */
const settled = <A>(fiber: Fiber.Fiber<A, Failure>, stopped: A): Effect.Effect<A, Failure> =>
  Effect.flatMap(Fiber.await(fiber), (exit) =>
    Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause) ? Effect.succeed(stopped) : exit,
  );

interface NativesOf {
  readonly quark: InstalledQuark;
  readonly identity: QuarkIdentity;
  readonly events: QuarkProcessEvents;
  readonly refusal: ConfirmationRefusal;
  readonly calls: ReturnType<typeof makeCalls>;
  readonly commands: CommandBroker;
  readonly secrets: Effect.Success<ReturnType<typeof processSecrets>>;
  /** Its web surfaces, open for the run. */
  readonly pages: ProcessPages;
  /** Whether a stop was asked or the process has ended: nothing new starts. */
  readonly stopping: () => boolean;
  /** Answers once a stop was asked or the process has ended. */
  readonly stopped: Effect.Effect<void>;
  /** The quark spoke: what Node printed before it is no longer a failure's. */
  readonly spoke: () => void;
  /** One frame of a follow, on the event lane. */
  readonly emit: (event: FrameEvent) => void;
}

/** The handlers of the quark's native requests, for the scope of its run:
 * the requests held by the quark's own name for each end with it. */
export const nativeHandlers = Effect.fnUntraced(function* (of: NativesOf) {
  const { quark, identity, events, calls } = of;
  const confirmations = yield* Confirmations;
  const agents = yield* OwnAgents;
  const loopback = yield* LoopbackOffers;
  /** The ports it offers, by its name for each: gone with the run. */
  const offers = yield* FiberMap.make<string, never>();
  const uses = yield* FiberMap.make<string, { value?: unknown }, Failure>();
  const follows = yield* FiberMap.make<string, void, Failure>();
  const webRequests = yield* FiberMap.make<string, { value?: unknown }, Failure>();
  /** The quark's own card, asked outside any call, by its ID for it. */
  const quarkAsking = yield* FiberMap.make<string, ConfirmationOutcome, Failure>();

  /** Opens the quark's window at `place` for the call `id`, which must be one
   * this process is answering now: a quark opens its window only for someone
   * who asked something of it. The person behind the call moves there; an
   * agent's leaves their focus where it was. */
  const open = (id: string, place: QuarkPlace) =>
    Effect.gen(function* () {
      const call = calls.live(id);
      if (!call || of.stopping()) return yield* refuse(openOutsideCall(quark.manifest.title));
      const asker = call.asker;
      const caller = asker
        ? yield* asker.pipe(Effect.catch(() => Effect.succeed(undefined)))
        : undefined;
      // The call, or the process, may have ended while who was behind it was read.
      if (!calls.live(id) || of.stopping())
        return yield* refuse(openOutsideCall(quark.manifest.title));
      // A call that ends before the window opens didn't open it. Once open,
      // an agent's tool call shows it under the call.
      yield* Effect.raceFirst(
        Effect.mapError(events.open(place, caller?.kind === "person"), crossing).pipe(
          Effect.andThen(call.opened ? call.opened(place) : Effect.void),
        ),
        Effect.andThen(call.ended, refuse(openOutsideCall(quark.manifest.title))),
      );
    });

  /** Deliberately outside a call: its asker is this channel's quark. One
   * card per quark at a time; stopping the quark or ending its process
   * closes it unanswered. Refused before the person is asked where its card
   * or permission isn't one Matter takes, or its allowed action is off. */
  const quarkConfirmation = (id: string, input: unknown, permission: string | undefined) =>
    Effect.gen(function* () {
      if (of.stopping()) return { decision: "timeout" } as const;
      const card = Schema.decodeUnknownResult(confirmationInputSchema, {
        onExcessProperty: "error",
      })(input);
      if (Result.isFailure(card))
        return yield* refuse(invalid("That confirmation", issuesText(card.failure)));
      if (
        permission !== undefined &&
        !quark.manifest.permissions?.some((entry) => entry.id === permission)
      )
        return yield* refuse(invalid("That confirmation", "its permission is not declared"));
      const refusal = () => (permission === undefined ? undefined : of.refusal(permission));
      const before = refusal();
      if (before) return yield* refuse(before);
      if ((yield* FiberMap.size(quarkAsking)) > 0) return { decision: "busy" } as const;
      const asking = yield* FiberMap.run(
        quarkAsking,
        id,
        Effect.scoped(
          Effect.gen(function* () {
            const asked = yield* confirmations.ask(identity, card.success, undefined);
            const answer = yield* Effect.raceFirst(
              asked.outcome,
              of.stopped.pipe(Effect.as({ decision: "timeout" } as const)),
            );
            const after = answer.decision === "confirmed" && refusal();
            if (after) return yield* refuse(after);
            return answer;
          }),
        ),
      );
      // Its cancel, by its ID, closes it unanswered.
      return yield* settled(asking, { decision: "timeout" } as const);
    });

  /** A request of the quark's web surfaces, made in the call `call` where it
   * names one. Made in a call that has ended, it isn't sent, and says nothing
   * ran. A command, once sent, goes to its end and answers what it did,
   * whenever its call ends. Anything else still on its way when its call
   * ends is stopped: a page still waiting for its profile isn't made. */
  const web = (call: string | undefined, request: typeof webRequestSchema.Type) =>
    Effect.gen(function* () {
      const during = call === undefined ? undefined : calls.live(call);
      if (of.stopping()) return yield* refuse(new QuarkStopping());
      if (call !== undefined && !during)
        return yield* refuse(new WebCallEnded({ mayHaveRun: false }));
      // Whose call it is, as the host stamped it: who it says is behind it,
      // never what the quark says.
      const behind = during?.asker ? yield* Effect.option(during.asker) : Option.none();
      const person = Option.isSome(behind) && behind.value.kind === "person";
      const request$ = of.pages.request(request, person).pipe(
        Effect.map(answered),
        Effect.mapError((error) => wireOf(error) as Failure),
      );
      if (!during || request.op === "dispatch") return yield* request$;
      return yield* Effect.raceFirst(
        request$,
        during.ended.pipe(Effect.andThen(refuse(stoppedOnItsWay(request)))),
      );
    });

  return NativeRpcs.toHandlers({
    Generate(request) {
      return agents.generate(identity, request).pipe(
        Effect.map((value) => ({ value })),
        Effect.mapError((error) => wireOf(error) as Failure),
      );
    },
    Palette({ entries, search }) {
      return events.palette(entries, search);
    },
    Setup({ needs }) {
      return events.setup(needs);
    },
    LoopbackOffer({ id, port }) {
      return FiberMap.run(
        offers,
        id,
        Effect.scoped(Effect.andThen(loopback.offer(identity, port), Effect.never)),
        // There as this is answered: a window may ask for it next.
        { startImmediately: true },
      ).pipe(Effect.asVoid);
    },
    LoopbackWithdraw({ id }) {
      return FiberMap.remove(offers, id);
    },
    QuarkConfirm({ id, input, permission }) {
      return quarkConfirmation(id, input, permission);
    },
    QuarkConfirmCancel({ id }) {
      return FiberMap.remove(quarkAsking, id);
    },
    Log({ level, message, fields }) {
      return Effect.andThen(
        Effect.sync(() => of.spoke()),
        events.log(level, message, fields),
      );
    },
    Confirm({ call, input }) {
      // A card that can't be shown is never put to the person.
      const card = Schema.decodeUnknownResult(confirmationInputSchema, {
        onExcessProperty: "error",
      })(input);
      return Result.isSuccess(card) && !of.stopping()
        ? calls.confirmation(call, card.success)
        : Effect.succeed({ decision: "timeout" as const });
    },
    Notify({ notification }) {
      const parsed = Schema.decodeUnknownResult(notificationSchema, {
        onExcessProperty: "error",
      })(notification);
      if (Result.isFailure(parsed))
        return refuse(invalid("That notification", issuesText(parsed.failure)));
      return events.notify(parsed.success).pipe(
        Effect.map((outcome) => ({ outcome })),
        Effect.mapError(crossing),
      );
    },
    TellAgent({ to, text }) {
      const note = Schema.decodeUnknownResult(agentNoteSchema, { onExcessProperty: "error" })(text);
      if (Result.isFailure(note)) return refuse(invalid("That note", issuesText(note.failure)));
      return Effect.mapError(events.tellAgent(to, note.success), crossing);
    },
    Open({ call, place }) {
      const parsed = Schema.decodeUnknownResult(placeSchema, { onExcessProperty: "error" })(place);
      if (Result.isFailure(parsed))
        return refuse(invalid("That place", issuesText(parsed.failure)));
      return open(call, parsed.success);
    },
    GluonChanged({ kind, id }) {
      return events.gluonChanged(kind, id);
    },
    GluonRef(request) {
      // One an agent named is that agent's to name: the call it names must be
      // one this process is answering, and an agent's.
      if ("call" in request) {
        const live = calls.callWithin(request.call);
        if (!live) return refuse(invalid("That reference", "the call it was named in has ended"));
        if (!live.agent) return refuse(new NoCallingAgent({}));
      }
      return events.gluonRef(request).pipe(
        Effect.map((ref) => ({ ref })),
        Effect.mapError(crossing),
      );
    },
    Use({ use, ...request }) {
      return Effect.gen(function* () {
        if (yield* FiberMap.has(uses, use))
          return yield* refuse(invalid("That call", "its name is in use"));
        const fiber = yield* FiberMap.run(
          uses,
          use,
          events.use(request).pipe(Effect.map(answered), Effect.mapError(crossing)),
        );
        return yield* Fiber.join(fiber);
      });
    },
    CancelUse({ use }) {
      return FiberMap.remove(uses, use);
    },
    Follow({ follow, provider, service, member }) {
      return Effect.gen(function* () {
        if (yield* FiberMap.has(follows, follow))
          return yield* refuse(invalid("That follow", "its name is in use"));
        const following = yield* FiberMap.run(
          follows,
          follow,
          Effect.suspend(() => {
            // Frames go as the quark's own frames do, in order, on the
            // event lane, until this follow ends: none after.
            let current = true;
            return events
              .follow({ provider, service, member }, (frame) => {
                if (current && !of.stopping())
                  of.emit({ type: "frame", watch: follow, frame } satisfies FrameEvent);
              })
              .pipe(
                Effect.scoped,
                Effect.mapError(crossing),
                Effect.ensuring(
                  Effect.sync(() => {
                    current = false;
                  }),
                ),
              );
          }),
        );
        // Unfollow ends it by name: the follow answers that it ended.
        return yield* settled(following, undefined);
      });
    },
    Unfollow({ follow }) {
      return FiberMap.remove(follows, follow);
    },
    ...commandNatives(Effect.succeed(of.commands)),
    Agents({ request }) {
      if (of.stopping()) return refuse(new AgentsUnreachable());
      // A request that fits none is the quark's bug, refused as it crosses.
      // Who answers a question is the agent behind the call it names, as
      // this process holds that call: never anything the quark says.
      return Effect.try({
        try: () =>
          stampedRequest(agentsRequestOf(request), (id) => {
            const live = calls.callWithin(id);
            return live && { agent: live.agent?.known };
          }),
        catch: (error) => failureOf(error) as Failure,
      }).pipe(
        Effect.flatMap((asked) =>
          agents
            .request(identity, asked)
            .pipe(Effect.mapError((error) => wireOf(error) as Failure)),
        ),
        Effect.map(answered),
      );
    },
    Web({ id, call, request }) {
      return Effect.gen(function* () {
        const parsed = Schema.decodeUnknownResult(webRequestSchema, {
          onExcessProperty: "error",
        })(request);
        if (Result.isFailure(parsed))
          return yield* refuse(invalid("That web request", issuesText(parsed.failure)));
        if (yield* FiberMap.has(webRequests, id))
          return yield* refuse(invalid("That web request", "its ID is open already"));
        const fiber = yield* FiberMap.run(webRequests, id, web(call, parsed.success));
        return yield* Fiber.join(fiber);
      });
    },
    WebCancel({ id }) {
      return FiberMap.remove(webRequests, id);
    },
    // A secret's read or write is brief, and runs to its end however the
    // quark stops waiting: the one native that keeps no name of its own to
    // stop it (the process's end aborts it).
    Secret({ request }) {
      const parsed = Schema.decodeUnknownResult(secretRequest, { onExcessProperty: "error" })(
        request,
      );
      return Result.isSuccess(parsed)
        ? of.secrets.receive(parsed.success)
        : Effect.fail(failureOf(secretFailure("SECRET_INVALID_REQUEST")) as Failure);
    },
  });
});
