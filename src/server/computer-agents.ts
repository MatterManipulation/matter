import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { LinkedRequest, SubagentCall } from "../agent/protocol.ts";
import type {
  ComputerHelpersAnswer,
  ComputerHelpersAsked,
  ComputerToolAnswer,
  ComputerToolAsked,
} from "../contract/computer-agents.ts";
import {
  COMPUTER_IMAGE_MAX_BYTES,
  COMPUTER_IMAGE_MIMES,
  MESSAGE_MAX,
} from "../contract/computer-agents.ts";
import type { Device } from "../door/devices.ts";
import { Devices } from "../door/devices.ts";
import { AgentTools } from "../quark-host/agent-tools.ts";
import { CallAgents } from "../quark-host/call-agents.ts";
import type { Caller, ComputerCaller } from "../quark-host/callers.ts";
import { EndpointAccess, treeTokens } from "../quark-host/endpoint-access.ts";
import { MatterTools } from "../quark-host/matter-tools.ts";
import { QuarkStates } from "../quark-host/quark-states.ts";
import {
  type QuarkCallServices,
  quarksRunning,
  quarkToolsOf,
} from "../quark-host/quark-tools-of.ts";
import { Tasks } from "../quark-host/tasks.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import type { HelperConversation } from "../sdk/conversations.ts";
import { QUARK_LIMITS } from "../sdk/limits.ts";
import type { MATTER_TOOLS } from "../sdk/matter-names.ts";
import { failureContent } from "../sdk/mcp-results.ts";
import { Agent } from "./agent.ts";
import { Confirmations } from "./confirmations.ts";

/** The task a door's `matter_task` reads, by its input: none where the
 * input isn't one, which the tool itself then refuses. */
const taskAsked = Schema.decodeUnknownOption(Schema.Struct({ task: Schema.String }));

/** The agent process's request for a subagent call from `caller`: a start
 * under its origin, or a tree tool in the tree its helper roots. None when
 * the call and what it is about don't match. */
export const linkedRequestOf = (
  caller: ComputerCaller,
  call: SubagentCall,
): Extract<LinkedRequest, { kind: "start" | "call" }> | undefined => {
  const { device, name, tree } = caller;
  if (call.tool === "start")
    return tree?.kind === "start"
      ? { kind: "start", device, name, origin: tree.origin, input: call.input }
      : undefined;
  // Its waits are its computer's own, fed by the follow.
  if (call.tool === "wait") return undefined;
  if (tree?.kind !== "in") return undefined;
  const { helper, bound } = tree;
  if (call.tool !== "send")
    return { kind: "call", device, helper, tool: call.tool, input: call.input };
  return bound && { kind: "call", device, helper, tool: "send", input: call.input, bound };
};

/** A task of the asker's that goes on here, and how it stands. */
type GoesOn = NonNullable<ComputerToolAnswer["task"]>;

const IMAGE_MIMES: ReadonlySet<string> = new Set(COMPUTER_IMAGE_MIMES);
type ComputerImageMime = (typeof COMPUTER_IMAGE_MIMES)[number];

/** An answer's image payload exceeded the route's image bound: refused coded
 * instead of silently dropping the image. */
class ComputerImageTooLarge extends matterFailure<ComputerImageTooLarge>()("RESULT_TOO_LARGE", {
  fields: { description: Schema.String },
  unsent: ["description"],
  message: ({ description }) => description,
  guidance:
    "Capture one window instead of all of Matter, or ask for a smaller image; nothing was dropped silently.",
}) {}

/** The tool's answer, as another computer takes it: its text parts and image
 * parts within `COMPUTER_IMAGE_MAX_BYTES` and `QUARK_LIMITS.images`, and the
 * task it goes on as here. An image past those bounds becomes a coded
 * `RESULT_TOO_LARGE` failure, never a silent drop. */
const answerOf = (result: CallToolResult, task?: GoesOn): ComputerToolAnswer => {
  const parts: ComputerToolAnswer["content"][number][] = [];
  let imageCount = 0;
  let imageBytes = 0;
  for (const part of result.content) {
    if (part.type === "text") {
      parts.push({ type: "text", text: [...part.text].slice(0, MESSAGE_MAX).join("") });
      continue;
    }
    if (part.type === "image") {
      imageCount += 1;
      imageBytes += part.data.length;
      if (
        !IMAGE_MIMES.has(part.mimeType) ||
        part.data.length === 0 ||
        imageCount > QUARK_LIMITS.images ||
        imageBytes > COMPUTER_IMAGE_MAX_BYTES
      ) {
        const description =
          imageBytes > COMPUTER_IMAGE_MAX_BYTES
            ? `The image answer was ${Math.ceil(imageBytes / 1024)} KB; at most ${Math.ceil(COMPUTER_IMAGE_MAX_BYTES / 1024)} KB crosses between computers.`
            : imageCount > QUARK_LIMITS.images
              ? `The answer attached ${imageCount} images; at most ${QUARK_LIMITS.images} cross between computers.`
              : `The answer carried an unsupported image (${part.mimeType || "empty"}).`;
        return answerOf(failureContent(new ComputerImageTooLarge({ description })));
      }
      parts.push({
        type: "image",
        mimeType: part.mimeType as ComputerImageMime,
        data: part.data,
      });
    }
  }
  if (parts.length > 16 && parts.slice(16).some((part) => part.type === "image"))
    return answerOf(
      failureContent(
        new ComputerImageTooLarge({
          description: "The answer had too many parts to carry its images between computers.",
        }),
      ),
    );
  return {
    content: (parts.length > 0
      ? parts
      : [{ type: "text" as const, text: "(It answered nothing to read.)" }]
    ).slice(0, 16),
    ...(result.isError ? { isError: true as const } : {}),
    ...(task ? { task } : {}),
  };
};

/** Whether `caller` acts for the tree `device`'s computer started, `tree`. */
const inTree = (device: string, tree: string | undefined) => (caller: Caller) => {
  if (caller.kind === "computer") return caller.device === device && tree === undefined;
  if (caller.kind !== "agent" || caller.conversation.kind !== "helper") return false;
  const { parent } = caller.conversation;
  return (
    parent.kind === "computer" &&
    parent.device === device &&
    (tree === undefined || parent.tree === tree)
  );
};

/** What the routes answer beside an answer: the asker was unpaired before
 * it was given (404), or runs another build (409); a follow that failed
 * here answers 500. */
export type Refused = "unpaired" | "outdated";

/**
 * What another computer's Matter asks here for its agents, as a paired
 * device: one call `computerToolAskedSchema` allows, run by Matter's own tool
 * runner with that computer as its caller, and the follow of the trees of
 * helpers it started here (`LinkedTrees`, in the agent process). The door's
 * two routes are its thin adapters (`served-routes.ts`).
 */
export class ComputerAgents extends Context.Service<
  ComputerAgents,
  {
    readonly tool: (
      device: Device,
      asked: ComputerToolAsked,
      still: Effect.Effect<boolean>,
    ) => Effect.Effect<ComputerToolAnswer | Refused>;
    readonly follow: (
      device: Device,
      asked: ComputerHelpersAsked,
      still: Effect.Effect<boolean>,
    ) => Effect.Effect<ComputerHelpersAnswer | Refused | "failed">;
  }
>()("@matter/ComputerAgents") {
  static readonly layer = Layer.effect(
    ComputerAgents,
    Effect.gen(function* () {
      const tools = yield* MatterTools;
      const agentTools = yield* AgentTools;
      const callAgents = yield* CallAgents;
      const running = quarksRunning(yield* QuarkStates);
      const served = yield* Effect.context<QuarkCallServices>();
      const agent = yield* Agent;
      const devices = yield* Devices;
      const access = yield* EndpointAccess;
      const tasks = yield* Tasks;
      const confirmations = yield* Confirmations;
      const run = yield* FiberSet.makeRuntime<never>();

      /** One follow per device at a time: the later ends the earlier, and
       * waits for it, before anything of it is applied. */
      const lanes = new Map<string, Semaphore.Semaphore>();
      const current = new Map<string, Deferred.Deferred<void>>();
      const laneOf = (device: string) => {
        const known = lanes.get(device);
        if (known) return known;
        const made = Semaphore.makeUnsafe(1);
        lanes.set(device, made);
        return made;
      };

      /** What closed trees held ends with them: their helpers' tokens and
       * the tasks their calls became. */
      const ended = Effect.fn("ComputerAgents.ended")(function* (
        device: string,
        closed: readonly HelperConversation[],
      ) {
        const trees = new Set(
          closed.flatMap((helper) =>
            helper.parent.kind === "computer" ? [helper.parent.tree] : [],
          ),
        );
        for (const tree of trees) {
          yield* access.revoke(treeTokens(device, tree));
          yield* tasks.cancelOf(inTree(device, tree));
          yield* callAgents.gone(inTree(device, tree));
        }
      });

      /** Unpair of a device: its trees, tasks, cards and tokens end, the
       * tokens first, so nothing of them acts while the rest ends. Run again
       * for a call that ran as its device was unpaired: it is idempotent. */
      const unpaired = (device: string) =>
        Effect.gen(function* () {
          yield* access.revoke(treeTokens(device));
          const follower = current.get(device);
          if (follower) yield* Deferred.succeed(follower, undefined);
          current.delete(device);
          lanes.delete(device);
          yield* tasks.cancelOf(inTree(device, undefined));
          yield* callAgents.gone(inTree(device, undefined));
          yield* confirmations.closeComputer(device);
          yield* agent
            .linked({ kind: "close-device", device })
            .pipe(
              Effect.catch((error) =>
                Effect.logWarning("Closing an unpaired computer's trees failed", error),
              ),
            );
        });
      yield* devices.unpaired((device) => {
        run(unpaired(device));
      });
      yield* devices.off(() => {
        for (const follower of current.values()) Deferred.doneUnsafe(follower, Effect.void);
      });

      // Where what a quark's call shows is sent from: the door's own scope,
      // as the endpoint's calls get the endpoint's, so a call that goes on
      // as a task ends whenever it ends, its request answered long before.
      // (A computer's call has no conversation here: nothing shows under
      // it, but its end still passes through what would.)
      const serving = yield* Effect.scope;

      /** One call of `asked.tool` as `caller`, by Matter's own dispatch
       * (its one hop, input checks and bounds), with this computer's quarks
       * as the caller's request reaches them: answered with the task it
       * became, if it became one. */
      const call = (caller: ComputerCaller, asked: ComputerToolAsked) =>
        Effect.gen(function* () {
          const became = yield* Ref.make<GoesOn | undefined>(undefined);
          const becameTask = (task: GoesOn) => Ref.set(became, task);
          const quarks = quarkToolsOf({
            tools: agentTools,
            running,
            identity: false,
            call: {
              caller,
              engineCall: undefined,
              scope: serving,
              becameTask,
            },
            context: served,
          });
          // Authenticated device identity from the session, never from the request:
          // every confirmation card this call raises names this device and closes on unpair.
          const asker = Effect.succeed({
            kind: "computer" as const,
            name: caller.name,
            device: caller.device,
          });
          const result = yield* tools.call(asked.tool, asked.input, {
            quarks,
            caller,
            asker,
            becameTask,
          });
          return answerOf(result, yield* Ref.get(became));
        });

      /** `matter_task` for `caller`, held while its task goes on, up to
       * `waitMs`: its end, once it has one, else how it stands now. */
      const taskRead = (
        caller: ComputerCaller,
        asked: Extract<ComputerToolAsked, { tool: typeof MATTER_TOOLS.task }>,
      ) =>
        Effect.gen(function* () {
          const id = Option.getOrUndefined(taskAsked(asked.input))?.task;
          if (id !== undefined && (yield* tasks.going(id, caller)) !== undefined)
            yield* tasks.ended(id).pipe(Effect.timeoutOption(Duration.millis(asked.waitMs)));
          // How it stands read before its answer: one that ends between is read again.
          const status = id === undefined ? undefined : yield* tasks.going(id, caller);
          const answer = yield* call(caller, asked);
          return id !== undefined && status !== undefined
            ? { ...answer, task: { id, status } }
            : answer;
        });

      const tool = Effect.fn("ComputerAgents.tool")(function* (
        device: Device,
        asked: ComputerToolAsked,
        still: Effect.Effect<boolean>,
      ) {
        if (asked.build !== __MATTER_BUILD__) return "outdated" as const;
        const named = { kind: "computer", device: device.id, name: device.name } as const;
        const bound = "bound" in asked ? asked.bound : undefined;
        const caller: ComputerCaller =
          asked.tool === "matter_subagent_start"
            ? { ...named, tree: { kind: "start", origin: asked.origin } }
            : "helper" in asked
              ? { ...named, tree: { kind: "in", helper: asked.helper, bound } }
              : named;
        const answer = yield* "waitMs" in asked ? taskRead(caller, asked) : call(caller, asked);
        // Unpaired as it ran: what it started ends as Unpair's close does.
        if (!(yield* still)) {
          yield* unpaired(device.id);
          return "unpaired" as const;
        }
        return answer;
      });

      const follow = Effect.fn("ComputerAgents.follow")(function* (
        device: Device,
        asked: ComputerHelpersAsked,
        still: Effect.Effect<boolean>,
      ) {
        if (asked.build !== __MATTER_BUILD__) return "outdated" as const;
        const mine = yield* Deferred.make<void>();
        // The earlier follow of this device ends before this one applies anything.
        const earlier = current.get(device.id);
        current.set(device.id, mine);
        if (earlier) yield* Deferred.succeed(earlier, undefined);
        return yield* Effect.gen(function* () {
          const answer = yield* laneOf(device.id).withPermit(
            Effect.gen(function* () {
              if (yield* Deferred.isDone(mine))
                return { helpers: [] } satisfies ComputerHelpersAnswer;
              // Applying closed trees and revoking their tokens/tasks is one unit:
              // a client aborting the HTTP request must never leave closed helpers'
              // tokens or tasks alive.
              yield* Effect.uninterruptible(
                Effect.gen(function* () {
                  const closed = yield* agent.linked({
                    kind: "apply",
                    device: device.id,
                    helpers: asked.helpers,
                  });
                  yield* ended(device.id, closed);
                }),
              );
              return yield* changesOf(device.id, asked, mine);
            }).pipe(Effect.scoped),
          );
          if (!(yield* still)) return "unpaired" as const;
          return answer;
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (current.get(device.id) === mine) current.delete(device.id);
            }),
          ),
        );
      });

      /** What differs, at once when something does; else once something
       * changes, a later follow ends this one, or the wait is over. Heard
       * before it reads, so a change between the two wakes it. */
      const changesOf = (
        device: string,
        asked: ComputerHelpersAsked,
        ends: Deferred.Deferred<void>,
      ) =>
        Effect.gen(function* () {
          const changed = yield* Deferred.make<void>();
          yield* agent.linkedNews.heard(device, () => Deferred.doneUnsafe(changed, Effect.void));
          const read = agent.linked({ kind: "changes", device, helpers: asked.helpers });
          const now = yield* read;
          if (now.helpers.length > 0 || asked.waitMs === 0) return now;
          const woke = yield* Effect.raceFirst(Deferred.await(changed), Deferred.await(ends)).pipe(
            Effect.timeoutOption(Duration.millis(asked.waitMs)),
          );
          if (Option.isNone(woke) || (yield* Deferred.isDone(ends)))
            return { helpers: [] } satisfies ComputerHelpersAnswer;
          return yield* read;
        });

      return ComputerAgents.of({
        tool: (device, asked, still) =>
          tool(device, asked, still).pipe(
            Effect.catch((error) =>
              Effect.as(
                Effect.logWarning("Another computer's call failed", error),
                answerOf(failureContent(error)),
              ),
            ),
          ),
        // Failed, it answers no change it can't vouch for: X backs off and asks again.
        follow: (device, asked, still) =>
          follow(device, asked, still).pipe(
            Effect.catch((error) =>
              Effect.as(
                Effect.logWarning("Another computer's follow failed", error),
                "failed" as const,
              ),
            ),
          ),
      });
    }),
  );
}
