import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { text } from "../home/file.ts";
import { HELPER_ACCESS, type HelperAccess } from "../home/helpers.ts";
import { offers } from "../sdk/agent-choices.ts";
import { DISK_PATH } from "../sdk/disk.ts";
import { failureAccount, problemText } from "../sdk/errors.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import { failureContent } from "../sdk/mcp-results.ts";
import type { EngineOption } from "./drivers/engine.ts";
import { DEFAULT_CHOICE, MODEL_OPTION } from "./drivers/engine.ts";
import {
  accessOfMode,
  carriedMode,
  ENGINE_IDS,
  type EngineId,
  engineNamed,
  engineSpec,
} from "./engines.ts";
import { SubagentChoiceRefused, SubagentInputInvalid } from "./subagent-failures.ts";

// Matter's subagent tools' words and inputs, and how a helper's mode and
// choices read: shared by `Helpers`, which runs helpers, and the endpoint.

/** What a call of the subagent tools answers its agent: what it did, or why not. */
export const subagentResultSchema = Schema.Struct({ text: Schema.String, failed: Schema.Boolean });
export type SubagentResult = typeof subagentResultSchema.Type;

const DESCRIPTION_LIMIT = 200;
const PROMPT_LIMIT = 200_000;

/** The one field a tool takes the computer it acts on by, `on`: left out,
 * this one. Every tool that acts on another computer takes this field, so a
 * call that came from another computer is refused it by its key alone (one hop). */
export const ON_FIELD = "on";
// No least length: an empty one names no computer, and is refused in words.
export const onComputerField = Schema.optionalKey(
  Schema.String.check(Schema.isMaxCodePoints(256)),
).annotate({
  description: `ID or name from ${MATTER_TOOLS.computers}; none: here.`,
});

/** What the start tool takes, on every engine, from every caller: a helper
 * goes on any engine, the caller's own included. */
export const subagentInput = Schema.Struct({
  // Any engine, as `matter_engines` takes one: the start checks it is one
  // (`engineNamed`), so a wrong name is told in the start's own words.
  engine: text(128).annotate({
    description: `One ${MATTER_TOOLS.engines} lists.`,
  }),
  description: text(DESCRIPTION_LIMIT).annotate({
    description: "A few words for its row.",
  }),
  prompt: text(PROMPT_LIMIT).annotate({
    description: "The whole task: it knows nothing else.",
  }),
  access: Schema.optionalKey(Schema.Literals(HELPER_ACCESS)).annotate({
    description: "Less than yours: read changes nothing, asks asks before each change.",
  }),
  isolation: Schema.optionalKey(Schema.Literals(["shared", "worktree"])).annotate({
    description:
      "worktree: a checkout of its own from your commit, made and set up first, for edits beside yours: merge its branch. Its folder may go once merged; its branch stays. Default shared: your folder.",
  }),
  choices: Schema.optionalKey(Schema.Record(text(256), text(512))).annotate({
    description: `Its model and options by ID, as ${MATTER_TOOLS.engines} lists them.`,
  }),
  [ON_FIELD]: onComputerField,
  // The origin's own path: absolute, as that computer reads it.
  folder: Schema.optionalKey(
    text(4_096).check(
      Schema.isPattern(DISK_PATH, {
        message: "An absolute path on that computer, such as /src/app",
      }),
    ),
  ).annotate({
    description: "Only with on (omit locally): absolute path there; none: where its Matter works.",
  }),
});

/** What the start tool says it does: the one always loaded. */
export const SUBAGENT_DESCRIPTION = `Starts a subagent on any engine in this folder or with on there, in the background; prefer it to your engine's own: the person can write to it. Pick model, effort and access from ${MATTER_TOOLS.engines}; else the person's last, access at most yours.`;

/** The caller answers a question by field, just as its card does. The asks
 * store checks the answer against the waiting question’s exact fields. */
export const answerSubagentInput = Schema.Struct({
  question: text(64).annotate({ description: "Its ID, from Matter's message." }),
  answers: Schema.Record(Schema.String, Schema.Json).annotate({
    description: "By field key, as the message's fields take them.",
  }),
});
export const ANSWER_SUBAGENT_DESCRIPTION =
  "Answers your subagent's question, when its task or the person's instructions settle it.";

/** How the tools that reach a helper take it: by the name its start gave
 * it, which an agent knows and the person reads; its ID only where two
 * share a name, which the refusal then names (`SUBAGENT_NAME_SHARED`). */
const NAMED = "Its name; its ID only where two share one.";

/** A message to a helper of the caller's tree, by its name, and nothing else:
 * a helper's model, effort and mode are its start's, then the person's. */
export const sendSubagentInput = Schema.Struct({
  subagent: text(DESCRIPTION_LIMIT).annotate({ description: NAMED }),
  message: text(PROMPT_LIMIT).annotate({ description: "What to tell it." }),
});
export const SEND_SUBAGENT_DESCRIPTION =
  "Sends a subagent a message, into its running turn where it can; it answers its starter.";

/** What the tool that stops a subagent takes, on every engine. */
export const stopSubagentInput = Schema.Struct({
  subagent: text(DESCRIPTION_LIMIT).annotate({ description: NAMED }),
});

/** A helper of the caller's tree to read, and where its earlier lines
 * start; none lists the tree's helpers. */
export const readSubagentInput = Schema.Struct({
  subagent: Schema.optionalKey(text(DESCRIPTION_LIMIT)).annotate({ description: NAMED }),
  before: Schema.optionalKey(text(256)).annotate({
    description: "For earlier lines: the cursor a read named.",
  }),
});
export const READ_SUBAGENT_DESCRIPTION =
  "Reads a subagent's state, time at work and latest lines; without one, lists the subagents here.";

export const STOP_SUBAGENT_DESCRIPTION = "Stops a subagent's turn: no answer comes from it.";

/** The longest a wait stays, under the shortest any engine Matter starts
 * lets a call to its endpoint stay open: Codex's, Pi's and Claude Code's,
 * 3,660 s as Matter sets them (`MATTER_TOOL_TIMEOUT_S`); OpenCode's is 12 h. */
export const SUBAGENT_WAIT_MAX_S = 3_600;

/** Which of the caller's helpers to wait for, and for how long. */
export const waitSubagentInput = Schema.Struct({
  subagents: Schema.optionalKey(
    Schema.Array(text(DESCRIPTION_LIMIT)).check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  ).annotate({ description: "Their names; none waits for all yours at work." }),
  seconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: SUBAGENT_WAIT_MAX_S })),
  ).annotate({ description: `At most ${SUBAGENT_WAIT_MAX_S}, the default.` }),
});
export const WAIT_SUBAGENT_DESCRIPTION =
  "Waits for your subagents, only when this turn needs a result: a report or question answers it.";

/** `access` as the helper's engine's mode. */
export function askedMode(engine: EngineId, access: HelperAccess): string {
  const spec = engineSpec(engine);
  return access === "read" ? spec.readOnlyMode : spec.modes[access];
}

/** `mode` on `engine` as the tool's `access` names it, or the engine's own
 * name for a mode off those steps. */
export function accessName(engine: EngineId, mode: string): string {
  return mode === engineSpec(engine).readOnlyMode ? "read" : (accessOfMode(engine, mode) ?? mode);
}

/** The most a helper on `helper` may run in: its parent's mode, read where
 * its parent stands (`parentMode`, none when it can't be read), carried to
 * the helper's engine. Without an equal, a declared parent mode other than
 * read-only gives the helper's asks mode; missing, unreadable or unknown
 * modes stay read-only. This fallback does not rank the parent's native modes. */
export function boundOf(
  parent: { engine: EngineId; modes: readonly string[]; mode: string | undefined },
  helper: { engine: EngineId; modes: readonly string[] },
): string {
  const target = engineSpec(helper.engine);
  const { mode } = parent;
  if (mode === undefined || !parent.modes.includes(mode)) return target.readOnlyMode;
  const carried = carriedMode(parent.engine, mode, helper.engine);
  if (carried && helper.modes.includes(carried)) return carried;
  return mode !== engineSpec(parent.engine).readOnlyMode && helper.modes.includes(target.modes.asks)
    ? target.modes.asks
    : target.readOnlyMode;
}

/** `options` with `choices` applied, as a helper's will be once its engine opens. */
export function chosenOf(
  options: readonly EngineOption[] | undefined,
  choices: Readonly<Record<string, string>>,
): readonly EngineOption[] {
  return (options ?? []).map((option) =>
    Object.hasOwn(choices, option.id)
      ? { ...option, current: choices[option.id] ?? option.current }
      : option,
  );
}

/** What a helper is on, by its engine's names: each of its model and effort
 * as chosen, else the engine's own default as it says, none where it says none. */
export function runsOn(engine: EngineId, options: readonly EngineOption[]) {
  const named = (id: string) => {
    const option = options.find((each) => each.id === id);
    if (!option) return undefined;
    const value = option.current === DEFAULT_CHOICE ? option.default : option.current;
    return value === undefined
      ? undefined
      : (option.values.find((each) => each.value === value)?.name ?? value);
  };
  return { model: named(MODEL_OPTION), effort: named(engineSpec(engine).effortOption) };
}

/** The start's answer: its name, what it runs on and, when its start named
 * no model, whose that is (`unnamed`), how its reports come and where what
 * each one's first line means is read (the guide's topic subagents), and,
 * once, the tools that act on it, which take that name. After an earlier
 * start of the same starter's (`again`) that is a line: it has read the rest.
 * No ID: an agent has no reason to print one where the person reads. */
export function startedText(
  name: string,
  engine: EngineId,
  on: readonly (string | undefined)[],
  unnamed?: string,
  again = false,
) {
  const spec = engineSpec(engine);
  const whose = unnamed ? `; the model is ${unnamed}: none was named` : "";
  const started = `Subagent "${name}" on ${spec.title} started (${on.filter(Boolean).join(", ")}${whose}).`;
  if (again) return `${started} Its reports wake you, and its tools take its name, as the others'.`;
  return `${started} Its reports come as messages from Matter, which wake you: continue other work, and end your turn when none is left; ${MATTER_TOOLS.subagentWait} only when this turn needs its result. What each report's first line means: ${MATTER_TOOLS.quarkGuide} topic subagents. ${nextTools(engine, name, true)}`;
}

/** How an agent sends the helper `name` a message, said where it may want
 * to (a start, a read, an end): the tool and its input, which an engine
 * that hasn't loaded the tool otherwise guesses. */
export const sendWith = (name: string) =>
  `${MATTER_TOOLS.subagentSend} with subagent "${name}" and your message`;

/** The tools that act on the helper `name`, as the start (`reads`) and the
 * message of its end name them, once. */
export function nextTools(engine: EngineId, name: string, reads = false): string {
  const { subagentStop, subagentAnswer, subagentRead } = MATTER_TOOLS;
  const read = reads ? `, read it with ${subagentRead}` : "";
  return engineSpec(engine).asksInReply
    ? `If it asks something, it asks in its reply: answer or go on with ${sendWith(name)}; ${subagentStop} stops it${read}.`
    : `Go on with ${sendWith(name)}, stop with ${subagentStop}${read}; answer its questions with ${subagentAnswer}.`;
}

/** What an engine offers, as a refused choice names it. */
function offeredText(options: readonly EngineOption[]): string {
  return options
    .map((option) => `${option.id} (${option.values.map((each) => each.value).join(", ")})`)
    .join("; ");
}

/** A failure as the call's answer, in the shape Matter's tools answer one. */
export function failedWith(error: unknown): SubagentResult {
  const [part] = failureContent(error).content;
  return { text: part?.text ?? failureAccount(error), failed: true };
}

/** What a helper's engine hears when it proposes a plan: its plan is its
 * answer, which the agent that started it reads. */
export const HELPER_PLAN =
  "Matter took this plan as your answer: the agent that gave you this task reads it and decides what to do. End your turn now.";

/** A choice the engine doesn't offer, refused saying what it does. */
export const refusedChoice = (
  engine: EngineId,
  offered: readonly EngineOption[],
  choices: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    for (const [id, value] of Object.entries(choices)) {
      const option = offered.find((each) => each.id === id);
      if (!(option && offers(option.values, value)))
        return yield* new SubagentChoiceRefused({
          words: `${engineSpec(engine).title} has no ${id} ${value}`,
          agentHint: `It offers ${offeredText(offered)}.`,
        });
    }
  });

/** The modes a helper's engine runs in, as Matter names them: its
 * read-only mode and one for each of the person's accesses. */
export const modesOf = (engine: EngineId) => {
  const { readOnlyMode, modes } = engineSpec(engine);
  return [readOnlyMode, ...Object.values(modes)];
};

/** A start's input as the start tool takes it, on an engine Matter has, or
 * why not, in the start's own words: decided before anything is made. */
export function startInputOf(
  input: unknown,
): Result.Result<typeof subagentInput.Type & { engine: EngineId }, SubagentInputInvalid> {
  const parsed = Schema.decodeUnknownResult(subagentInput)(input, { onExcessProperty: "error" });
  if (Result.isFailure(parsed))
    return Result.fail(
      new SubagentInputInvalid({
        words: problemText(parsed.failure),
        agentHint: "Call it again with the input its schema describes.",
      }),
    );
  const engine = engineNamed(parsed.success.engine);
  if (!engine)
    return Result.fail(
      new SubagentInputInvalid({
        words: `Matter has no engine ${parsed.success.engine}`,
        agentHint: `Name one of ${ENGINE_IDS.join(", ")}.`,
      }),
    );
  return Result.succeed({ ...parsed.success, engine });
}
