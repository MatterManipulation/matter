import { constants } from "node:os";
import * as Schema from "effect/Schema";
import { isCodedFailure, matterFailure } from "../sdk/coded-error.ts";
import { type Problem, problemAccount, problemOf } from "../sdk/errors.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import { EngineFailure, RequestFailed, type TurnEnd } from "./drivers/engine.ts";
import { type EngineId, engineSpec } from "./engines.ts";

/** Why a turn failed, as its end says it. */
type FailedHow = Pick<
  Extract<TurnEnd, { outcome: "failed" }>,
  "cause" | "signInProvider" | "model" | "ended" | "said" | "tool" | "denied" | "noCredit"
>;

/** An engine refused its tools whole because one tool's input holds a
 * pattern it can't read (Antigravity checks every schema with Go's regular
 * expressions, which have no lookaround or backreference): no turn runs
 * until that tool is gone. `whose`: one of Matter's own tools, a quark's
 * through Matter, or another MCP server's that the engine itself loads. */
class ToolsRefused extends matterFailure<ToolsRefused>()("ENGINE_TOOLS_REFUSED", {
  fields: {
    engine: Schema.String,
    tool: Schema.optionalKey(Schema.String),
    whose: Schema.Literals(["matter", "quark", "other"]),
  },
  unsent: ["engine", "whose"],
  message: ({ engine, tool }) =>
    `${engine} refused its tools because ${tool ? `the tool ${tool}` : "one of them"} has a pattern in its input that ${engine} can't read`,
}) {
  get guidance() {
    return {
      matter: "Choose another agent for this conversation.",
      quark:
        "Turn off the quark that tool belongs to in Settings → Quarks, or choose another agent.",
      other: `Remove that MCP server from ${this.engine}'s own settings, or choose another agent.`,
    }[this.whose];
  }
}

const MATTERS_OWN: ReadonlySet<string> = new Set(Object.values(MATTER_TOOLS));

/** The refusal of `engine`'s tools, from the tool its turn named. */
function toolsRefused(engine: EngineId, tool: FailedHow["tool"]): ToolsRefused {
  const whose = !tool
    ? "matter"
    : !tool.ours
      ? "other"
      : MATTERS_OWN.has(tool.name)
        ? "matter"
        : "quark";
  return new ToolsRefused({
    engine: engineSpec(engine).title,
    ...(tool ? { tool: tool.name } : {}),
    whose,
  });
}

/** A turn the engine failed, its model failed, or that ended with the engine,
 * in the person's words. The engine's own diagnosis stays in its report. */
export function turnFailure(engine: EngineId, how: FailedHow = {}): string {
  const { title } = engineSpec(engine);
  if (how.cause === undefined && how.model && how.denied)
    return "This model isn't offered for your account. Choose another model";
  if (how.cause === undefined && how.model)
    return "The model didn't answer. Choose another model, or send again";
  if (how.cause === "signedOut" && how.signInProvider)
    return `Sign in to ${how.signInProvider} again in ${title}, or choose a model from another provider`;
  if (how.cause === "signedOut")
    return `${title} needs you to sign in again. Sign in to ${title}, or pick another agent`;
  if (how.cause === undefined && how.noCredit)
    return "The model's provider says your account there has no credit left. Add credit on that provider's site, or choose another model";
  if (how.cause === undefined && how.denied)
    return (
      how.said ??
      `Your ${title} account isn't allowed to do this. Choose another model, or ask whoever manages the account`
    );
  if (how.cause === "toolsRefused") {
    const refused = toolsRefused(engine, how.tool);
    return `${refused.message}. ${refused.guidance}`;
  }
  if (how.cause === undefined && !how.ended)
    return how.said
      ? `${title} couldn't finish this turn: ${how.said}`
      : `${title} couldn't finish this turn`;
  switch (how.cause) {
    case "modelUnreachable":
      return how.said ?? "The model couldn't be reached";
    case "overloaded":
      return `${title} is overloaded right now`;
    case "usageLimit":
      return `${title}'s usage limit is reached`;
    case "rateLimited":
      return `${title} is busy right now, try again shortly`;
    case "contextFull":
      return `The conversation is too long for ${title}: compact it to go on`;
    case undefined:
      return `${title} stopped unexpectedly`;
  }
}

export const isEngineFailure = Schema.is(EngineFailure);
/** A session's visible failure keeps the driver's tag without replacing the
 * typed failure that its operation passes to the process edge. */
export function engineProblem(error: unknown): Problem {
  if (!isEngineFailure(error)) return problemOf(error);
  const report = error.detail?.report;
  return {
    code: error._tag,
    message: error.message,
    ...(error.guidance ? { guidance: error.guidance } : {}),
    ...(error.agentGuidance ? { agentGuidance: error.agentGuidance } : {}),
    ...(typeof report === "string" ? { report } : {}),
  };
}
export const engineAccount = (error: unknown) => problemAccount(engineProblem(error));

/** How many causes deep a line for Matter's log says. */
const CAUSES_SAID = 4;
/** What caused `error`, and what caused that. */
const causesOf = (error: unknown, deep = CAUSES_SAID): readonly unknown[] => {
  const cause =
    typeof error === "object" && error !== null && "cause" in error ? error.cause : undefined;
  return cause === undefined || deep === 0 ? [] : [cause, ...causesOf(cause, deep - 1)];
};
/** What the Claude Agent SDK calls a failure of its own (`errorClass`): known
 * words alone, so nothing it was sent or told can stand there. */
const SDK_CLASSES: ReadonlySet<unknown> = new Set([
  "aborted",
  "control_request_failed",
  "error_result",
  "executable_launch_failed",
  "executable_not_found",
  "initialize_timeout",
  "process_exited_nonzero",
  "process_killed_by_signal",
  "spawn_failed",
]);
/** What an error holds that quotes what it was made from. */
const QUOTES = ["input", "body", "data", "issues"];

interface Facts {
  readonly code?: unknown;
  readonly exitCode?: unknown;
  readonly signal?: unknown;
  readonly errorClass?: unknown;
}
/** `name`, and the facts beside it that are a number or a word Matter knows. */
const factsOf = (name: string, { code, exitCode, signal, errorClass }: Facts): string =>
  [
    name,
    ...(SDK_CLASSES.has(errorClass) ? [errorClass] : []),
    ...(typeof code === "string" && Object.hasOwn(constants.errno, code) ? [code] : []),
    ...(Number.isInteger(code) ? [`code ${code}`] : []),
    ...(Number.isInteger(exitCode) ? [`exit code ${exitCode}`] : []),
    ...(typeof signal === "string" && Object.hasOwn(constants.signals, signal) ? [signal] : []),
  ].join(", ");
/** What a cause is, by what its class and the system name it, and never a
 * word of its own: an SDK's or a parser's message can hold what was sent, a
 * credential or a path. None for what isn't an error. */
const causeNamed = (cause: unknown): string | undefined => {
  if (cause instanceof RequestFailed) return `${cause.request} failed`;
  if (isEngineFailure(cause)) return factsOf(cause._tag, { code: cause.detail?.code });
  if (isCodedFailure(cause)) return cause.code;
  if (!(cause instanceof Error)) return undefined;
  const { name } = cause.constructor;
  return factsOf(name, QUOTES.some((field) => field in cause) ? {} : (cause as Facts));
};
/** `engineAccount` for a line of Matter's log: with each cause named
 * (`causeNamed`), once. */
export const loggedAccount = (error: unknown): string =>
  [
    engineAccount(error),
    ...new Set(causesOf(error).flatMap((cause) => causeNamed(cause) ?? [])),
  ].join("\nBecause: ");
