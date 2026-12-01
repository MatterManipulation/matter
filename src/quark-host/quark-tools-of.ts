import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { operationName } from "../sdk/tool-names.ts";
import type { AgentTools } from "./agent-tools.ts";
import { callerViewer } from "./callers.ts";
import type { QuarkTools } from "./matter-tools/table.ts";
import type { MainRequests, OwnAgents } from "./ports.ts";
import type { QuarkLogs } from "./quark-log.ts";
import type { QuarkStates } from "./quark-states.ts";
import {
  callQuarkTool,
  type QuarkCall,
  QuarksFailed,
  QuarksStarting,
  toolDefinition,
} from "./quark-tools.ts";
import type { Tasks } from "./tasks.ts";

/** The host's quarks, when they are ready to serve: otherwise why not. */
export const quarksRunning = (states: QuarkStates["Service"]) =>
  Effect.gen(function* () {
    if ((yield* states.raw).hostStatus === "ready") return;
    const { hostStatus, hostError } = yield* SubscriptionRef.get(states.state);
    return yield* Effect.fail(
      hostStatus === "failed" ? new QuarksFailed({ hostError }) : new QuarksStarting(),
    );
  });

/** What a quark's call runs over. */
export type QuarkCallServices = AgentTools | MainRequests | Tasks | OwnAgents | QuarkLogs;

/**
 * The quarks' tools as one caller's request reaches them, the endpoint's and
 * another computer's alike: an operation as `matter_quark_operations` lists
 * it, named apart from its quark as `matter_quark_call` takes it, and a call
 * by the path a call of the tool itself takes. `found` runs once the called
 * tool is found: the endpoint lets its request's bound go then.
 */
export const quarkToolsOf = ({
  tools,
  running,
  identity,
  call,
  context,
  found = Effect.void,
}: {
  readonly tools: AgentTools["Service"];
  readonly running: Effect.Effect<void, QuarksFailed | QuarksStarting>;
  readonly identity: boolean;
  readonly call: QuarkCall;
  readonly context: Context.Context<QuarkCallServices>;
  readonly found?: Effect.Effect<void>;
}): QuarkTools => {
  const apart = (quark: string, operation: Parameters<typeof toolDefinition>[0]) => ({
    ...toolDefinition(operation, quark, identity),
    name: operationName(quark, operation.name),
  });
  const viewer = callerViewer(call.caller);
  return {
    list: (quark) =>
      Effect.andThen(running, tools.quarkTools(quark, viewer)).pipe(
        Effect.map((each) => each.map(({ operation }) => apart(quark, operation))),
      ),
    one: (quark, operation) =>
      Effect.andThen(running, tools.operation(quark, operation, viewer)).pipe(
        Effect.map((one) => apart(quark, one.operation)),
      ),
    call: (quark, operation, input) =>
      callQuarkTool(
        call,
        Effect.andThen(running, tools.operation(quark, operation, viewer)).pipe(
          Effect.tap(() => found),
        ),
        input,
      ).pipe(Effect.provideContext(context)),
  };
};
