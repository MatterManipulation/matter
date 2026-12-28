import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import type { JSValueHandle } from "quickjs-wasi";
import { matterFailure } from "../sdk/coded-error.ts";
import { problemOf } from "../sdk/errors.ts";
import type { JsonValue } from "../sdk/json.ts";

/** What one run of a script may use. Its time on the server's own thread is
 * the tightest: a script that spins stalls Matter for `cpuMs` once, and is
 * then stopped for good. */
export const SCRIPT_LIMITS = {
  /** The most a script's text may be, in code points. */
  text: 16_384,
  /** The time a run computes for, its waits on tools not counted. */
  cpuMs: 500,
  /** The whole run, waits and all. */
  runMs: 60_000,
  memoryBytes: 64 * 1024 * 1024,
  /** Calls of tools in one run, and at once: each may ask an upstream. */
  calls: 50,
  /** Of what went wrong, in characters: a script may throw a whole answer. */
  problem: 2_000,
  atOnce: 4,
} as const;

/** A script that didn't finish, and why (`problem`, for the agent that wrote it). */
export class ScriptFailed extends matterFailure<ScriptFailed>()("SCRIPT_FAILED", {
  fields: { problem: Schema.String },
  unsent: ["problem"],
  message: "It ran into a problem.",
  agentGuidance: ({ problem }) =>
    `Fix the script, or only try it again if what it reads was down.\n${problem}`,
}) {}
const failed = (problem: string) =>
  new ScriptFailed({ problem: problem.slice(0, SCRIPT_LIMITS.problem) });

/** The engine, loaded and compiled on the first run and kept: quarks' tests
 * carry this module without it. */
const loaded = async () => {
  const [{ QuickJS }, bytes] = await Promise.all([
    import("quickjs-wasi"),
    readFile(fileURLToPath(import.meta.resolve("quickjs-wasi/quickjs.wasm"))),
  ]);
  return { QuickJS, wasm: await WebAssembly.compile(bytes) };
};
let kept: ReturnType<typeof loaded> | undefined;
const engine = Effect.tryPromise({
  try: () => {
    kept ??= loaded();
    return kept;
  },
  catch: (error) => {
    kept = undefined;
    return failed(`Matter's script engine didn't load. ${problemOf(error).message}`);
  },
});

/** Runs a script's function and hands its end out as JSON: values cross as
 * text alone, so nothing of the server's is ever reachable from inside. */
const HARNESS = `(script, ask, done, failed, last) => {
  const call = async (tool, input) => JSON.parse(await ask(String(tool), JSON.stringify(input ?? {})));
  script(call, JSON.parse(last))
    .then((value) => done(JSON.stringify(value)))
    .catch((error) => failed(JSON.stringify(error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : { name: "Thrown", message: String(error) })));
}`;

/** Ends `run` at a run's whole time. */
export const inRunTime = <A, E, R>(run: Effect.Effect<A, E, R>) =>
  Effect.timeoutOrElse(run, {
    duration: SCRIPT_LIMITS.runMs,
    orElse: () => Effect.fail(failed(`It hadn't finished after ${SCRIPT_LIMITS.runMs / 1000} s.`)),
  });

/** How a script calls a tool: its name and input, answered with its value. */
export type ScriptCall = (
  tool: string,
  input: JsonValue,
) => Effect.Effect<JsonValue | undefined, Error>;

/**
 * Runs `script`, the body of an async function, in an engine of its own that
 * goes with the run. It reaches `call` and `last` and nothing else: no
 * files, network, timers or modules. Answers what it returned.
 */
export const runScript = Effect.fn("runScript")(function* (
  script: string,
  last: JsonValue,
  call: ScriptCall,
) {
  return yield* running(script, last, call).pipe(Effect.scoped, inRunTime);
});

const running = Effect.fnUntraced(function* (
  script: string,
  last: JsonValue,
  call: ScriptCall,
): Effect.fn.Return<JsonValue | undefined, ScriptFailed, Scope.Scope> {
  const { QuickJS, wasm } = yield* engine;
  let spent = 0;
  let began = 0;
  const overran = () => spent + performance.now() - began > SCRIPT_LIMITS.cpuMs;
  /** It ended: what it still computes is stopped. */
  let over = false;
  const vm = yield* Effect.acquireRelease(
    Effect.promise(() =>
      QuickJS.create({
        wasm,
        memoryLimit: SCRIPT_LIMITS.memoryBytes,
        interruptHandler: () => over || overran(),
      }),
    ),
    (vm) => Effect.sync(() => vm.dispose()),
  );
  const ended = yield* Deferred.make<JsonValue | undefined, ScriptFailed>();
  const end = (exit: Exit.Exit<JsonValue | undefined, ScriptFailed>) => {
    over = true;
    Deferred.doneUnsafe(ended, exit);
  };
  /** Calls under way: with none, a script that hasn't ended never will. */
  let asked = 0;
  let waiting = 0;
  /** Lets the script compute, after `step`, until it waits or ends. */
  const compute = (step: () => void) => {
    began = performance.now();
    let threw: string | undefined;
    try {
      step();
      vm.executePendingJobs();
    } catch (error) {
      threw = error instanceof Error ? accountOf(error) : String(error);
    }
    const late = overran();
    spent += performance.now() - began;
    if (late) end(Exit.fail(failed(`It computed for more than ${SCRIPT_LIMITS.cpuMs} ms.`)));
    else if (threw !== undefined) end(Exit.fail(failed(threw)));
    else if (waiting === 0)
      end(Exit.fail(failed("It waits on something that never comes: only call() answers.")));
  };
  const atOnce = yield* Semaphore.make(SCRIPT_LIMITS.atOnce);
  // Its calls end with it.
  const inRun = yield* FiberSet.makeRuntime<never>();
  const ask = (...[tool, input]: JSValueHandle[]) => {
    const name = tool?.toString() ?? "";
    const given = JSON.parse(input?.toString() ?? "{}") as JsonValue;
    const answer = vm.newPromise();
    waiting += 1;
    asked += 1;
    if (asked > SCRIPT_LIMITS.calls) {
      end(Exit.fail(failed(`It made more than ${SCRIPT_LIMITS.calls} calls.`)));
      return answer.handle;
    }
    const answered = (settle: () => void) =>
      Effect.sync(() => {
        waiting -= 1;
        compute(settle);
      });
    // Never answered while the script still computes: it asked from there.
    inRun(
      Effect.andThen(Effect.yieldNow, atOnce.withPermit(call(name, given))).pipe(
        Effect.matchEffect({
          onSuccess: (value) =>
            answered(() => answer.resolve(vm.newString(JSON.stringify(value ?? null)))),
          onFailure: (error) =>
            answered(() => answer.reject(vm.newError(`${name}: ${callProblem(error)}`))),
        }),
      ),
    );
    return answer.handle;
  };
  compute(() => {
    const body = vm.evalCode(`(async (call, last) => {${script}\n})`, "script");
    vm.evalCode(HARNESS, "matter")
      .consume((harness) =>
        vm.callFunction(
          harness,
          vm.undefined,
          body,
          vm.newFunction("ask", ask),
          vm.newFunction("done", (value) => {
            end(
              Exit.succeed(
                value === undefined || value.isUndefined
                  ? undefined
                  : (JSON.parse(value.toString()) as JsonValue),
              ),
            );
            return vm.undefined;
          }),
          vm.newFunction("failed", (error) => {
            end(Exit.fail(failed(accountOf(JSON.parse(error?.toString() ?? "{}") as Error))));
            return vm.undefined;
          }),
          vm.newString(JSON.stringify(last)),
        ),
      )
      .dispose();
  });
  return yield* Deferred.await(ended);
});

/** An error thrown inside, with the script's own lines it came from. */
function accountOf({ name, message, stack }: Pick<Error, "name" | "message" | "stack">): string {
  const lines = (stack ?? "").split("\n").filter((line) => /\bscript:\d/.test(line));
  return [`${name}: ${message}`, ...lines.map((line) => line.trim())].join("\n");
}

/** A tool's failure as the script's error says it: its words, then the
 * agent's next step. */
export function callProblem(error: Error): string {
  const { message, guidance, agentGuidance, code } = problemOf(error);
  return [code ? `${message} (${code})` : message, agentGuidance ?? guidance]
    .filter(Boolean)
    .join(" ");
}
