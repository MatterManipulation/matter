import { join } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { QUARK_PACKAGE } from "../sdk/build/package-manifest.ts";
import type { WireCallPart } from "../sdk/call-parts.ts";
import { type CodedFailure, matterFailure } from "../sdk/coded-error.ts";
import type { QuarkDescriptor, QuarkManifest } from "../sdk/contracts.ts";
import { invalidInput } from "../sdk/errors.ts";
import { GLUONS_META } from "../sdk/gluons.ts";
import { isJsonObject, isJsonValue, type JsonValue } from "../sdk/json.ts";
import { QUARK_LIMITS } from "../sdk/limits.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import { jsonContent, textContent } from "../sdk/mcp-results.ts";
import type { QuarkPlace } from "../sdk/places.ts";
import { operationName, operationTool } from "../sdk/tool-names.ts";
import { contextBytes, jsonBytes, tooLarge } from "./answer-size.ts";
import { CallAgents } from "./call-agents.ts";
import type { Asker, PermissionAsk } from "./call-options.ts";
import { attachedContent } from "./call-parts.ts";
import {
  type Caller,
  callerViewer,
  HOST_VIEWER,
  requestCallerFor,
  type ToolViewer,
  toolCallerFor,
} from "./callers.ts";
import { type CallTarget, identityOf, idOf } from "./identity.ts";
import type { PersonTurns } from "./person-turns.ts";
import { OwnAgents, unthrown } from "./ports.ts";
import { QuarkStates } from "./quark-states.ts";
import { cardVisibleTo, operationVisibleTo } from "./quark-tools.ts";
import { Router } from "./router.ts";

/** A quark has no operation of that name: `meant`, the one it has that the
 * caller may have meant, by its whole name. */
class NoSuchOperation extends matterFailure<NoSuchOperation>()("UNKNOWN_OPERATION", {
  fields: { title: Schema.String, named: Schema.String, meant: Schema.optionalKey(Schema.String) },
  unsent: ["title", "named", "meant"],
  message: ({ title }) => `${title} doesn't offer that action.`,
  agentGuidance: ({ title, named, meant }) =>
    `${meant ? `Its name is ${meant}.` : `${MATTER_TOOLS.quarkOperations} lists its operations.`}\n${title} has no operation ${named}.`,
}) {}
class NoSuchTool extends matterFailure<NoSuchTool>()("UNKNOWN_OPERATION", {
  fields: { tool: Schema.String },
  unsent: ["tool"],
  message: "No running quark offers that action.",
  agentGuidance: ({ tool }) =>
    `${MATTER_TOOLS.quarks} lists the quarks, and ${MATTER_TOOLS.quarkOperations} each one's tools.\nNo running quark has a tool ${tool}.`,
}) {}
/** A script's call can't wait on the person, who doesn't know of it. */
class AsksThePerson extends matterFailure<AsksThePerson>()("SCRIPT_TOOL_ASKS", {
  fields: { tool: Schema.String },
  unsent: ["tool"],
  message: "It needs the person's answer.",
  agentGuidance: ({ tool }) => `${tool} asks the person: call it yourself.`,
}) {}
export const noSuchTool = (tool: string) => new NoSuchTool({ tool });

/** A quark's tool as an agent reaches it, resolved before anything runs: the
 * running quark that serves it, whose allowed action, input check and deadline apply. */
export interface AgentTool {
  quark: QuarkDescriptor;
  operation: QuarkManifest["operations"][number];
}

const asError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)));

/**
 * Quarks' tools as agents reach them: by name, resolved to the running quark
 * that serves each, and run under its allowed action and input check, with
 * the agent behind the call stamped on it. Matter's own documents of a
 * quark's cards and the revision an installation runs, for the endpoint.
 */
export class AgentTools extends Context.Service<
  AgentTools,
  {
    /** The tool `name` visible to `viewer`; one of a quark that isn't running says why. */
    readonly tool: (name: string, viewer: ToolViewer) => Effect.Effect<AgentTool, CodedFailure>;
    /** One of `quarkId`'s tools visible to `viewer`, as an agent names it apart
     * from its quark (`wait_for` of `matter_<id>_wait_for`). The name in the
     * quark's code is its author's: an agent that gives it hears the one to use. */
    readonly operation: (
      quarkId: string,
      named: string,
      viewer: ToolViewer,
    ) => Effect.Effect<AgentTool, CodedFailure>;
    /** The tools of the running quark `quarkId` visible to `viewer`. */
    readonly quarkTools: (
      quarkId: string,
      viewer: ToolViewer,
    ) => Effect.Effect<AgentTool[], CodedFailure>;
    /** Runs a tool an agent called, under its allowed action and input
     * check. `turns` hears when the call asks the person, and how they
     * answered; `agent` is the agent that called, as Matter's endpoint knows
     * it; `toolCall`, Matter's ID for its call, which its card gets too. */
    readonly runTool: (
      target: CallTarget,
      name: string,
      input: unknown,
      turns?: PersonTurns,
      agent?: Caller,
      toolCall?: string,
      /** The run a caller on Matter's page saw, as the palette's index that
       * names the tool: refused once the quark has started again. An agent's
       * call is bound to none. */
      run?: number,
      /** Shows under the call the window its handler opened at `place`. */
      opened?: (place: QuarkPlace) => Effect.Effect<void>,
      /** Puts Matter's own line under the call (`CallOptions.told`). */
      told?: (line: string) => Effect.Effect<void>,
    ) => Effect.Effect<CallToolResult, Error>;
    /** What a tool answers `agent`, as its method gives it: for a script,
     * whose calls no one watches. An allowed action the person hasn't turned
     * on refuses the call, and no card asks for it. */
    readonly value: (
      tool: AgentTool,
      input: JsonValue,
      agent: Caller,
    ) => Effect.Effect<JsonValue | undefined, Error>;
    /** A tool called by its name with no agent behind it, as Matter's own tests reach one. */
    readonly query: (name: string, input: unknown) => Effect.Effect<CallToolResult, Error>;
    /** The MCP App document of an installed quark's card visible to `viewer`,
     * by its path in the package installed now, running or not yet; undefined
     * for a card it doesn't have or the viewer cannot see. */
    readonly cardDocument: (
      quarkId: string,
      view: string,
      viewer: ToolViewer,
    ) => Effect.Effect<string | undefined>;
    /** The package an installation runs, by its revision. */
    readonly revisionOf: (installation: string) => Effect.Effect<string | undefined>;
  }
>()("@matter/AgentTools") {
  static readonly layer: Layer.Layer<
    AgentTools,
    never,
    QuarkStates | Router | CallAgents | OwnAgents
  > = Layer.effect(
    AgentTools,
    Effect.gen(function* () {
      const states = yield* QuarkStates;
      const router = yield* Router;
      const callAgents = yield* CallAgents;
      const agents = yield* OwnAgents;
      const fail = <A>(error: CodedFailure): Effect.Effect<A, CodedFailure> => Effect.fail(error);
      /** The running quark's tool of that name, whole. */
      const toolNamed = (quarkId: string, named: string) =>
        Effect.gen(function* () {
          const quark = yield* router.running(yield* router.named(quarkId));
          const operation = quark.manifest.operations.find((entry) => entry.name === named);
          if (!operation)
            return yield* fail<AgentTool>(
              new NoSuchOperation({ title: quark.manifest.title, named }),
            );
          return { quark, operation };
        });
      const tool = (name: string, viewer: ToolViewer) =>
        Effect.gen(function* () {
          const found = (yield* states.raw).quarks.flatMap((quark) =>
            quark.manifest.operations
              .filter(
                (operation) =>
                  operation.name === name && operationVisibleTo(operation, quark, viewer),
              )
              .map((operation) => ({ quark, operation })),
          );
          // A quark that is off may have a name a running one has taken since.
          const chosen = found.find(({ quark }) => quark.status === "ready") ?? found[0];
          if (!chosen) return yield* fail<AgentTool>(new NoSuchTool({ tool: name }));
          yield* router.running(chosen.quark);
          return chosen;
        });
      /** The agent behind a call of `chosen`, as its quark and a card name it. */
      const behindCall = (agent: Caller, chosen: ReturnType<typeof identityOf>) =>
        Effect.gen(function* () {
          const caller = yield* toolCallerFor(agent, chosen.installation, agents.describe);
          const callAgent = yield* callAgents.of(agent, chosen.id);
          // Named only when a request needs it.
          const asker: Asker = requestCallerFor(agent, agents.describe).pipe(
            Effect.catch((error) => {
              const cause = unthrown(error);
              return cause instanceof Error ? Effect.fail(cause) : Effect.die(cause);
            }),
          );
          return { caller, callAgent, asker };
        }).pipe(Effect.mapError((failure) => asError(unthrown(failure))));
      const runTool = (
        target: CallTarget,
        name: string,
        input: unknown,
        turns?: PersonTurns,
        agent?: Caller,
        toolCall?: string,
        run?: number,
        opened?: (place: QuarkPlace) => Effect.Effect<void>,
        told?: (line: string) => Effect.Effect<void>,
      ): Effect.Effect<CallToolResult, Error> =>
        Effect.gen(function* () {
          const { quark, operation } = yield* toolNamed(idOf(target), name);
          if (agent && !operationVisibleTo(operation, quark, callerViewer(agent)))
            return yield* fail<CallToolResult>(
              new NoSuchOperation({ title: quark.manifest.title, named: name }),
            );
          // The tool is this installation's package's from here on: who
          // called may wait on Matter's records, and the call goes to no other.
          const chosen = typeof target === "string" ? identityOf(quark) : target;
          const behind = agent ? yield* behindCall(agent, chosen) : undefined;
          if (!isJsonValue(input))
            return yield* Effect.fail(
              invalidInput(operation.name, "input must be JSON", {
                detail: { inputSchema: operation.inputSchema },
              }),
            );
          // Only an agent's direct call may ask the person to turn its tool's
          // action on: standing again at their yes as the same life of that
          // agent, in the same mode as when its card was raised.
          const ask: PermissionAsk | undefined =
            agent && behind
              ? {
                  standing: Effect.all([
                    callAgents.of(agent, chosen.id),
                    agents.modeOf(agent),
                  ]).pipe(
                    Effect.map(([now, mode]) => `${now.known.id} ${mode}`),
                    Effect.orElseSucceed(() => "gone"),
                  ),
                  engine: agents.engineOf(agent),
                }
              : undefined;
          let parts: readonly WireCallPart[] = [];
          const result = yield* router.into(
            chosen,
            { service: operation.service, member: operation.member, input },
            false,
            {
              ...(turns ? { turns } : {}),
              parts: (attached) => {
                parts = attached;
              },
              ...(operation.effect ? { agent: operation.effect } : {}),
              ...behind,
              ...(ask ? { ask } : {}),
              ...(toolCall ? { toolCall } : {}),
              ...(opened ? { opened } : {}),
              ...(told ? { told } : {}),
              ...(run === undefined ? {} : { run }),
            },
          );
          // Its answer as the agent reads it: a text as itself, nothing as
          // done, anything else as its JSON.
          const content: CallToolResult =
            typeof result === "string"
              ? textContent(result)
              : result === undefined || result === null
                ? textContent("Done.")
                : jsonContent(result);
          const attached = yield* attachedContent(
            parts,
            quark,
            (kind, id) => router.gluons(chosen, "describe", { kind, id }),
            operation.effect,
          ).pipe(Effect.mapError(asError));
          content.content.push(...attached.content);
          const stamped: CallToolResult = attached.gluons.length
            ? {
                ...content,
                _meta: {
                  [GLUONS_META]: attached.gluons.map(({ kind, id, title }) => ({
                    kind,
                    id,
                    title,
                  })),
                },
              }
            : content;
          // A card draws the method's object answer through MCP's structured result.
          const answer =
            operation.card && isJsonObject(result)
              ? { ...stamped, structuredContent: result }
              : stamped;
          yield* Effect.try(() => {
            tooLarge(operation.name, jsonBytes(answer), QUARK_LIMITS.resultBytes, operation.effect);
            tooLarge(
              operation.name,
              contextBytes(answer),
              QUARK_LIMITS.agentResultBytes,
              operation.effect,
            );
          }).pipe(Effect.mapError(({ cause }) => asError(cause)));
          return answer;
        });
      return AgentTools.of({
        tool,
        operation: (quarkId, named, viewer) =>
          Effect.gen(function* () {
            const quark = yield* router.running(yield* router.named(quarkId));
            const { operations, title } = quark.manifest;
            const visible = operations.filter((entry) => operationVisibleTo(entry, quark, viewer));
            const operation = visible.find((entry) => entry.name === operationTool(quarkId, named));
            if (operation) return { quark, operation };
            // The two other names a tool has: its whole one, and its author's in the code.
            const meant = visible.find((entry) => entry.name === named || entry.member === named);
            return yield* fail<AgentTool>(
              new NoSuchOperation({
                title,
                named,
                meant: meant && operationName(quarkId, meant.name),
              }),
            );
          }),
        quarkTools: (quarkId, viewer) =>
          Effect.map(Effect.flatMap(router.named(quarkId), router.running), (quark) =>
            quark.manifest.operations
              .filter((operation) => operationVisibleTo(operation, quark, viewer))
              .map((operation) => ({ quark, operation })),
          ),
        runTool,
        value: ({ quark, operation }, input, agent) =>
          Effect.gen(function* () {
            const chosen = identityOf(quark);
            return yield* router.into(
              chosen,
              { service: operation.service, member: operation.member, input },
              false,
              {
                ...(yield* behindCall(agent, chosen)),
                // A card its handler raises ends the call: nobody is asked.
                asker: Effect.fail(new AsksThePerson({ tool: operation.name })),
                ...(operation.effect ? { agent: operation.effect } : {}),
              },
            );
          }),
        query: (name, input) =>
          Effect.flatMap(tool(name, HOST_VIEWER), ({ quark, operation }) =>
            runTool(identityOf(quark), operation.name, input),
          ),
        cardDocument: (quarkId, view, viewer) =>
          Effect.gen(function* () {
            const quark = (yield* states.raw).quarks.find((each) => each.manifest.id === quarkId);
            const installed = (yield* Ref.get(states.installed)).find(
              (each) => each.installation === quark?.installation,
            );
            if (!quark || !installed || !cardVisibleTo(quark, view, viewer)) return undefined;
            return join(installed.directory, QUARK_PACKAGE.cards, `${view}.html`);
          }),
        revisionOf: (installation) =>
          Effect.map(
            Ref.get(states.installed),
            (all) => all.find((quark) => quark.installation === installation)?.revision,
          ),
      });
    }),
  );
}
