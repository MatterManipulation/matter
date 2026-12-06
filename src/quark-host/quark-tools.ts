import { randomUUID } from "node:crypto";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { CallShows, EngineCall } from "../agent/protocol.ts";
import { listedJsonSchema } from "../sdk/build/wire-json-schema.ts";
import { CARD_META, type OpenedWindow, openedWindow } from "../sdk/cards.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import type { MatterState, QuarkDescriptor } from "../sdk/contracts.ts";
import type { ConversationAddress } from "../sdk/conversations.ts";
import { deadlineOf } from "../sdk/limits.ts";
import { ASKS_THE_PERSON } from "../sdk/matter-names.ts";
import { cardResource } from "../sdk/mcp-apps.ts";
import { failureContent } from "../sdk/mcp-results.ts";
import type { QuarkPlace } from "../sdk/places.ts";
import { PERMISSION_META, TIMEOUT_META, TOOL_NAME_META } from "../sdk/tool-names.ts";
import { type AgentTool, AgentTools } from "./agent-tools.ts";
import { agentOnlyPictures } from "./call-parts.ts";
import { type Caller, HOST_VIEWER, type ToolViewer } from "./callers.ts";
import { type CallMoment, drawsRunning, shownOf } from "./cards.ts";
import { identityOf } from "./identity.ts";
import { MATTER_TOOL_DEFINITIONS } from "./matter-tools.ts";
import { MainRequests, type OwnAgents } from "./ports.ts";
import type { QuarkLogs } from "./quark-log.ts";
import { Tasks, toolResult } from "./tasks.ts";

/** Matter's state has no host ready to serve quarks: why, as an agent's call is told. */
export class QuarksFailed extends matterFailure<QuarksFailed>()("QUARKS_FAILED", {
  fields: { hostError: Schema.optionalKey(Schema.String) },
  unsent: ["hostError"],
  message: "Matter's quarks couldn't start.",
  guidance: "Matter's own tools still work; the quarks need Settings → Quarks.",
  agentGuidance: ({ hostError }) =>
    `Matter's own tools still work; the quarks need Settings → Quarks.\nMatter's quarks couldn't start${hostError ? `: ${hostError}` : ""}`,
}) {}
export class QuarksStarting extends matterFailure<QuarksStarting>()("QUARKS_STARTING", {
  message: "Matter's quarks are starting",
  guidance: "Call again in a few seconds.",
}) {}

/** The requested identity on tools/list and matter_quark_operations. */
const identifiedTool = (tool: Tool, identity: boolean): Tool =>
  identity
    ? {
        ...tool,
        inputSchema: { ...tool.inputSchema, [TOOL_NAME_META]: tool.name },
      }
    : tool;
/** A quark operation as agents see it listed: MCP's fields and, when requested,
 * its exact identity, without routing fields (permission, deadline and method). Its
 * output schema isn't listed: Matter may answer in the tool's place, with a
 * coded failure or a task, which a client holding the tool to that schema
 * would refuse. Its structured content still reaches the agent. A tool with a
 * card names its MCP App, for a client that shows them. */
export function toolDefinition(
  {
    name,
    title,
    icons,
    description,
    inputSchema,
    annotations,
    execution,
    _meta,
    card,
  }: AgentTool["operation"],
  quark: string,
  identity = false,
): Tool {
  const { destructiveHint: _destructive, ...readAnnotations } = annotations ?? {};
  const listedAnnotations = annotations?.readOnlyHint ? readAnnotations : annotations;
  const {
    [PERMISSION_META]: _permission,
    [TIMEOUT_META]: _timeout,
    [CARD_META]: _card,
    ...visibleMeta
  } = _meta ?? {};
  const meta =
    card === undefined
      ? visibleMeta
      : { ...visibleMeta, ui: { resourceUri: cardResource(quark, card) } };
  return identifiedTool(
    {
      name,
      title,
      ...(icons ? { icons } : {}),
      description,
      inputSchema: listedJsonSchema(inputSchema),
      ...(listedAnnotations ? { annotations: listedAnnotations } : {}),
      ...(execution && execution.taskSupport !== "forbidden" ? { execution } : {}),
      ...(Object.keys(meta).length ? { _meta: meta } : {}),
    },
    identity,
  );
}

/** One quark tool's call, as the request that makes it knows it. */
export interface QuarkCall {
  readonly caller: Caller;
  /** The engine's own ID for the call, where the engine names it on the
   * request: Claude and Codex do. */
  readonly engineCall: EngineCall | undefined;
  /** Where what it shows is sent from, so a request gone doesn't cut it short. */
  readonly scope: Scope.Scope;
  /** Hears the task the call became, when it became one: another
   * computer's call says so in its answer. */
  readonly becameTask?: (task: {
    id: string;
    status: "running" | "waiting";
  }) => Effect.Effect<void>;
}

/** What `now` shows with the window the call opened, where it opened one:
 * under the call of an agent of Matter's, its conversation's. */
const withOpened = (
  caller: Caller,
  now: { to: ConversationAddress; shows: CallShows } | undefined,
  opened: OpenedWindow | undefined,
) => {
  if (!opened || caller.kind !== "agent") return now;
  return now
    ? { ...now, shows: { ...now.shows, opened } }
    : { to: caller.conversation, shows: { opened } };
};

/**
 * One quark tool as an agent calls it, by its name or through
 * matter_quark_call: `find` finds the tool, whose call answers by the tool's
 * own deadline, which waits while the person decides on a confirmation. A
 * call that runs past 30 s, or starts waiting for the person, answers with a
 * task and goes on. What it shows goes to the conversation that called under
 * the call's ID, each showing in place of the last, in order, and its result
 * carries the ID for an engine that pairs them by a result's `_meta`: a Codex
 * that named no call on its request.
 * A coded failure, whoever refused, is data with its next step for the agent.
 */
export const callQuarkTool = <E, R>(
  { caller, engineCall, scope, becameTask }: QuarkCall,
  find: Effect.Effect<AgentTool, E, R>,
  input: unknown,
) =>
  Effect.gen(function* () {
    const tool = yield* find;
    const tools = yield* AgentTools;
    const main = yield* MainRequests;
    const id = randomUUID();
    const { manifest } = tool.quark;
    // Only a call that can show anything asks its conversation's turn: one
    // whose tool has a card, or whose quark offers gluons or has a window,
    // by an agent of Matter's.
    const underCall =
      caller.kind === "agent" &&
      (tool.operation.card !== undefined ||
        Object.keys(manifest.gluons ?? {}).length > 0 ||
        manifest.window !== undefined)
        ? main.underCall
        : undefined;
    // The turn the call is made in, asked as it starts: what it shows is that
    // turn's, however late it arrives. Its answer waits for this.
    const turn =
      underCall && caller.kind === "agent"
        ? yield* Effect.forkIn(underCall.turnNow(caller.conversation), scope)
        : undefined;
    /** What has been sent to show, the last of it (`tail`: whether anything
     * shows under the call once it is out), and the moment it showed. */
    const sent = yield* Ref.make<{ tail: Effect.Effect<boolean>; moment: CallMoment }>({
      tail: Effect.succeed(false),
      moment: "running",
    });
    /** Whether anything shows under the call, once all sent is out. */
    const anyShown = Effect.flatMap(Ref.get(sent), ({ tail }) => tail);
    /** The window the call's handler opened, which every show from then on carries. */
    const opened = yield* Ref.make<OpenedWindow | undefined>(undefined);
    /** Shows `next` under the call, after what was sent before it; `again`,
     * the moment shown last, as an open shows its window. */
    const show = (next: CallMoment | "again") =>
      Effect.gen(function* () {
        const shown = yield* Deferred.make<boolean>();
        // Made the last and sent as one: a tail nothing completes would hold
        // every show and answer after it.
        yield* Effect.uninterruptible(
          Effect.flatMap(
            Ref.modify(sent, ({ tail, moment: last }) => {
              const moment = next === "again" ? last : next;
              return [
                { before: tail, moment },
                { tail: Deferred.await(shown), moment },
              ];
            }),
            ({ before, moment }) =>
              Effect.forkIn(
                Effect.gen(function* () {
                  const already = yield* before;
                  const now = underCall
                    ? withOpened(
                        caller,
                        yield* shownOf(tool, caller, id, input, moment).pipe(
                          Effect.orElseSucceed(() => undefined),
                        ),
                        yield* Ref.get(opened),
                      )
                    : undefined;
                  if (now && underCall)
                    yield* underCall.show(now.to, {
                      id,
                      ...(engineCall ? { call: engineCall } : {}),
                      owner: { id: manifest.id, title: manifest.title },
                      tool: tool.operation.name,
                      turn: turn ? yield* Fiber.join(turn) : null,
                      shows: now.shows,
                    });
                  yield* Deferred.succeed(shown, already || (now !== undefined && !!underCall));
                }),
                scope,
              ),
          ),
        );
        return Deferred.await(shown);
      });
    /** `result` naming the call's ID where an engine that names no call
     * needs it to join what shows: something shown, or, for a call that went
     * on (`goesOn`), whatever it may show later, as a window it opens. */
    const named = (result: CallToolResult, goesOn = false) =>
      Effect.map(Effect.andThen(turn ? Fiber.await(turn) : Effect.void, anyShown), (shows) =>
        (shows || (goesOn && underCall)) && !engineCall
          ? { ...result, _meta: { ...result._meta, [CARD_META]: id } }
          : result,
      );
    /** The calling conversation hears which of the answer's pictures are the
     * agent's alone before its agent reads them, and keeps no copy of those. */
    const withhold = (result: CallToolResult) => {
      const pictures = agentOnlyPictures(result);
      return pictures.length && caller.kind === "agent" && main.underCall
        ? main.underCall.withhold(caller.conversation, pictures)
        : Effect.void;
    };
    /** How a call that went on as a task ended shows: a card that ran shows
     * its end where it ran, and the report of one that finished carries what
     * it shows, which its line draws wherever the conversation drew none. */
    const ended = (result: CallToolResult, done: boolean) =>
      Effect.gen(function* () {
        yield* withhold(result);
        if (drawsRunning(tool)) yield* Effect.flatten(show({ result }));
        if (!done) return undefined;
        const shown = yield* shownOf(tool, caller, id, input, { result }).pipe(
          Effect.orElseSucceed(() => undefined),
        );
        return shown?.shows;
      });
    // What a show runs on, for the open the quark's process reports.
    const services = yield* Effect.context<AgentTools | OwnAgents | QuarkLogs>();
    /** A window its handler opened shows under the call from then on. */
    const onOpened = (place: QuarkPlace) => {
      const window = openedWindow(
        { id: manifest.id, title: manifest.title },
        undefined,
        place.view,
        place.params ?? {},
      );
      return window ? Effect.andThen(Ref.set(opened, window), show("again")) : Effect.void;
    };
    /** Matter's own line under the call, in its agent's conversation: what
     * the person decided on Matter's card for it. */
    const told =
      caller.kind === "agent" && main.underCall
        ? (line: string) =>
            Effect.gen(function* () {
              const said = main.underCall;
              if (!said || caller.kind !== "agent") return;
              yield* said.show(caller.conversation, {
                id,
                ...(engineCall ? { call: engineCall } : {}),
                owner: { id: manifest.id, title: manifest.title },
                tool: tool.operation.name,
                turn: turn ? yield* Fiber.join(turn) : null,
                shows: { card: null, ended: line },
              });
            })
        : undefined;
    // Sent, not waited for: what follows shows after it.
    yield* Effect.asVoid(show("running"));
    // The package resolved here is the one that runs it, however long the task waits to start.
    const chosen = identityOf(tool.quark);
    const outcome = yield* (yield* Tasks)
      .answer(
        {
          owner: { id: manifest.id, title: manifest.title },
          tool: tool.operation.name,
          caller,
          effect: tool.operation.effect,
          // The turn it is made in: stopping that turn ends what it asks the person.
          ...(caller.kind === "agent" && main.underCall
            ? { turn: main.underCall.turnNow(caller.conversation) }
            : {}),
        },
        (turns) =>
          tools.runTool(
            chosen,
            tool.operation.name,
            input,
            turns,
            caller,
            id,
            undefined,
            underCall &&
              ((place) => onOpened(place).pipe(Effect.asVoid, Effect.provideContext(services))),
            told,
          ),
        deadlineOf(tool.operation.timeoutMs),
        ended,
      )
      .pipe(
        // A call its request gave up shows that it ended, as one with no answer.
        Effect.onInterrupt(() => (drawsRunning(tool) ? Effect.asVoid(show("ended")) : Effect.void)),
      );
    if (outcome.kind === "answer") {
      yield* withhold(outcome.result);
      yield* Effect.asVoid(show({ result: outcome.result }));
      return yield* named(outcome.result);
    }
    const { id: task, status } = outcome.task;
    if (becameTask && (status === "running" || status === "waiting"))
      yield* becameTask({ id: task, status });
    return yield* named(toolResult(outcome), status === "running" || status === "waiting");
  }).pipe(
    // The one envelope, with the failure's detail: a failed quark's log, say.
    Effect.catch((failure) => Effect.succeed(failureContent(failure))),
  );

/** The quarks whose tools an agent's session lists: running, or starting or
 * stopping on the way to running again. */
const ON_THEIR_WAY = new Set<QuarkDescriptor["status"]>(["starting", "ready", "stopping"]);
export const sessionQuarks = (quarks: readonly QuarkDescriptor[]) =>
  quarks.filter((quark) => ON_THEIR_WAY.has(quark.status));

/** The skills folders of the quarks whose tools a session lists, which
 * Matter's own agents have as native skills from their session's start: of a
 * quark turned on whose package Matter checked and built, and which hasn't
 * failed. Main reads them from `quarks`, the host's state, as each starts. */
export const sessionSkills = (quarks: readonly QuarkDescriptor[]): string[] =>
  sessionQuarks(quarks).flatMap((quark) => (quark.skillsFolder ? [quark.skillsFolder] : []));

/** Whether `operation` of `quark` is visible to `viewer`: host-internal views
 * see every operation; callers see an `ownAgents` operation only when they
 * belong to `quark`'s installation. */
export const operationVisibleTo = (
  operation: Pick<QuarkDescriptor["manifest"]["operations"][number], "ownAgents">,
  quark: Pick<QuarkDescriptor, "installation">,
  viewer: ToolViewer,
): boolean =>
  !operation.ownAgents ||
  viewer.kind === "host" ||
  (viewer.installation !== undefined && viewer.installation === quark.installation);

/** Whether `view`'s MCP App card of `quark` is visible to `viewer`: host views
 * see every declared card; callers see only cards used by at least one tool
 * visible to them. */
export const cardVisibleTo = (
  quark: Pick<QuarkDescriptor, "installation" | "manifest">,
  view: string,
  viewer: ToolViewer,
): boolean =>
  Boolean(quark.manifest.cards?.[view]) &&
  (viewer.kind === "host" ||
    quark.manifest.operations.some(
      (operation) => operation.card === view && operationVisibleTo(operation, quark, viewer),
    ));

/** Every tool a session lists, as tools/list answers it: Matter's own where
 * the endpoint serves them, then each operation of the quarks on their way
 * that is visible to `viewer`. */
export const listedTools = (
  quarks: readonly QuarkDescriptor[],
  matter: boolean,
  identity: boolean,
  viewer: ToolViewer,
): Tool[] => [
  ...(matter ? MATTER_TOOL_DEFINITIONS.map((tool) => identifiedTool(tool, identity)) : []),
  ...sessionQuarks(quarks).flatMap((quark) =>
    quark.manifest.operations
      .filter((operation) => operationVisibleTo(operation, quark, viewer))
      .map((operation) => toolDefinition(operation, quark.manifest.id, identity)),
  ),
];

/** Each time what a session lists of the quarks' tools moves (one added,
 * changed or gone, a quark turned off, on or failed), from the host's state:
 * never for a quark started again on the same tools, as a dev rebuild is on
 * each save. Matter's own tools don't move while it runs. */
export const listMoves = (state: SubscriptionRef.SubscriptionRef<MatterState>) =>
  SubscriptionRef.changes(state).pipe(
    Stream.map(({ quarks }) => JSON.stringify(listedTools(quarks, false, false, HOST_VIEWER))),
    Stream.changes,
    Stream.drop(1),
    Stream.as(undefined),
  );

/** The tools of Matter's endpoint that only read, as tools/list marks them
 * (`readOnlyHint`): Matter's own so marked, and each quark operation its
 * quark declares `read: true`, of the quarks a session reaches. */
export const readTools = (quarks: readonly QuarkDescriptor[]): string[] =>
  listedTools(quarks, true, false, HOST_VIEWER).flatMap((tool) =>
    tool.annotations?.readOnlyHint === true ? [tool.name] : [],
  );

/** Tools that ask on every agent call. Their own first card offers to turn
 * an action on when it is off; the engine asks nothing more. */
export const askingTools = (quarks: readonly QuarkDescriptor[]): string[] =>
  listedTools(quarks, true, false, HOST_VIEWER).flatMap((tool) =>
    tool._meta?.[ASKS_THE_PERSON] === true ? [tool.name] : [],
  );
