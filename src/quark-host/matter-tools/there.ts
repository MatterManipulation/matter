import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { FOLLOW_BACKOFF, FOLLOW_GAP_MS } from "../../agent/follow-pace.ts";
import {
  type ComputerToolAnswer,
  FOLLOW_WAIT_MAX_MS,
  type PLAIN_TOOLS,
} from "../../contract/computer-agents.ts";
import { CHANGE_LOOK } from "../../sdk/appearance.ts";
import { matterFailure } from "../../sdk/coded-error.ts";
import { MATTER_REQUESTER } from "../../sdk/confirmations.ts";
import { QUARK_LIMITS } from "../../sdk/limits.ts";
import { MATTER_TOOLS } from "../../sdk/matter-names.ts";
import { codedFailureIn, failureContent } from "../../sdk/mcp-results.ts";
import { refusal } from "../../sdk/problems.ts";
import { SEE_WINDOWS } from "../../sdk/windows.ts";
import { isThrown } from "../../unmoved.ts";
import type { Caller } from "../callers.ts";
import type { PersonTurns } from "../person-turns.ts";
import { MainRequests, type PortFailure } from "../ports.ts";
import { type StopThere, Tasks, toolResult } from "../tasks.ts";

// What this computer's agents ask of another computer it added, for its
// tools whose input names one (`on`, `onComputerField`): asked there through
// its door as this computer's device (`POST /computer/tool`), answered there.

/** How long another computer has to answer a read: its own read, which
 * may start an engine to read it, and the way there. */
const ELSEWHERE_MS = 25_000;
/** The way there and back past what the other computer itself takes. */
const HEADROOM_MS = 15_000;
/** A quark's call or install there answers by its own 30 s, with a task if it goes on. */
const CALL_THERE_MS = QUARK_LIMITS.callMs + HEADROOM_MS;
/** A screenshot there answers by its window's 20 s plus the way there and back. */
const SCREENSHOT_THERE_MS = 20_000 + HEADROOM_MS;
/** A read of a task there is held this long while it goes on. */
const TASK_READ_MS = FOLLOW_WAIT_MAX_MS;
/** A cancel there, sent as the call here ends. */
const CANCEL_THERE_MS = 5_000;
/** A call here that goes on as another computer's task has no bound of its
 * own: that task's call keeps its own deadline there. */
const UNBOUNDED_HERE = Number.MAX_SAFE_INTEGER;

/** A computer `on` names, as main resolves it. */
export interface Named {
  readonly id: string;
  readonly name: string;
}

/** Another computer's answer, as this computer's agent reads it. */
export const thereResult = (there: ComputerToolAnswer): CallToolResult => ({
  content: there.content.map((part) =>
    part.type === "image"
      ? { type: "image" as const, data: part.data, mimeType: part.mimeType }
      : { type: "text" as const, text: part.text },
  ),
  ...(there.isError ? { isError: true } : {}),
});

/** The computer `on` names, when it names another: none when it is left
 * out or names this one. */
export const computerNamed = (on: string | undefined) =>
  on === undefined
    ? Effect.succeed(undefined)
    : Effect.flatMap(MainRequests, (main) => main.computerOn(on));

/** `tool` with `input` (its own, without `on`) on `computer`, answered there. */
export const askedThere = (
  computer: Named,
  tool: (typeof PLAIN_TOOLS)[number],
  input: unknown,
  withinMs = ELSEWHERE_MS,
) =>
  Effect.flatMap(MainRequests, (main) =>
    Effect.map(main.computerTool(computer.id, { tool, input }, withinMs), (answer) =>
      namedThere(computer, answer),
    ),
  );

/** `matter_appearance` on `computer`: that computer's look, read or changed
 * under its own "Change Matter's look" switch, and a change refused there
 * by that switch naming `computer`, whose Settings turns it on. */
export const appearanceThere = (computer: Named, input: unknown) =>
  Effect.map(askedThere(computer, MATTER_TOOLS.appearance, input), (answer) => {
    const result = thereResult(answer);
    if (codedFailureIn(result)?.code === "LOOK_CHANGE_OFF")
      return failureContent(
        refusal({
          ok: false,
          code: "LOOK_CHANGE_OFF",
          message: `The person turned off agents changing Matter's look on ${computer.name}.`,
          guidance: `Ask them to turn “${CHANGE_LOOK.title}” on in Settings → Allowed actions on ${computer.name}, or to choose in Settings → Appearance there.`,
        }),
      );
    return result;
  });

/** A coded failure answered on `computer`, as this computer's agent reads
 * it: its code and fields as they came, its words saying where it happened,
 * and its next step that what it names is asked there too, by `on`. Any
 * other answer is as it came. */
function namedThere(computer: Named, answer: ComputerToolAnswer): ComputerToolAnswer {
  const [first, ...rest] = answer.content;
  if (
    !answer.isError ||
    first === undefined ||
    first.type !== "text" ||
    !codedFailureIn({ content: [first] })
  )
    return answer;
  const failed = JSON.parse(first.text) as Record<string, unknown>;
  const on = `This is ${computer.name}'s answer: keep on "${computer.name}" in your next call.`;
  const named = {
    ...failed,
    message: `On ${computer.name}: ${String(failed.message)}`,
    guidance: typeof failed.guidance === "string" ? `${failed.guidance}\n${on}` : on,
  };
  return { ...answer, content: [{ ...first, text: JSON.stringify(named) }, ...rest] };
}

/** How long reads of a task there may go unanswered on end before this
 * call stops following it. */
const UNANSWERED_MS = 5 * 60_000;

/** The computer hasn't answered reads of its task for `UNANSWERED_MS` on
 * end: this computer stops following it, and says what that leaves. */
class TaskThereUnanswered extends matterFailure<TaskThereUnanswered>()("COMPUTER_TASK_UNANSWERED", {
  fields: { computer: Schema.String },
  message: ({ computer }) =>
    `${computer} hasn't answered for five minutes, so this stopped following its call there. What it was doing there may still be going on, or waiting for the person there.`,
  guidance: "Check there before calling it again.",
}) {}

/** A read there that failed with nothing answered: its task there goes on,
 * so it is read again after a pause. Any other failure ends the call here. */
const passing = (failure: PortFailure | TaskThereUnanswered) =>
  !(failure instanceof TaskThereUnanswered) &&
  !isThrown(failure) &&
  (failure.code === "COMPUTER_UNREACHABLE" || failure.code === "COMPUTER_DIDNT_ANSWER");

/** A stop there this computer can't confirm: what it left is unknown. */
const unknownThere = (computer: Named) =>
  `Stopped following here. Check the call on ${computer.name}.`;

/** What a cancel there answered, as its cancel here says it: none where
 * nothing of it goes on there (cancelled, or ended or gone already), else
 * that this computer stopped following it, and where to look. */
const leftThere = (computer: Named, answer: ComputerToolAnswer) => {
  const refused = codedFailureIn(thereResult(answer));
  const gone = refused
    ? refused.code === "TASK_ENDED" || refused.code === "UNKNOWN_TASK"
    : !answer.isError;
  return gone ? undefined : unknownThere(computer);
};

/** The task `id` on `computer` cancelled there, once, as the call here
 * ends cancelled: what is left there, as `leftThere` says it. */
const cancelledThere = (computer: Named, id: string) =>
  Effect.flatMap(MainRequests, (main) =>
    main
      .computerTool(
        computer.id,
        { tool: MATTER_TOOLS.taskCancel, input: { task: id } },
        CANCEL_THERE_MS,
      )
      .pipe(
        Effect.map((answer) => leftThere(computer, answer)),
        Effect.catch((failure) =>
          Effect.as(
            Effect.logWarning("Cancelling a task on another computer failed", failure),
            unknownThere(computer),
          ),
        ),
      ),
  );

/**
 * One call of a tool that may go on as a task on `computer` (a quark's call
 * or an install), asked there, and where it goes on there as a task, that
 * task's end, read held (`followedThere`). Its stop there is settled however
 * it ends, and told to `stop` from the moment it is asked: nothing left once
 * it answered or ended there; not known while the ask is out, or once a read
 * failed for good; and, ended here first (cancelled, or Matter quitting),
 * what the cancel there answered, sent once.
 */
const calledThere = (
  computer: Named,
  tool: (typeof PLAIN_TOOLS)[number],
  input: unknown,
  turns: PersonTurns,
  stop: StopThere,
) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const left = yield* Deferred.make<string | undefined>();
      stop(Deferred.await(left));
      const settled = (words: string | undefined) => Deferred.succeed(left, words);
      // Ended while asked: whether it began there isn't known.
      const there = yield* restore(askedThere(computer, tool, input, CALL_THERE_MS)).pipe(
        Effect.onError(() => settled(unknownThere(computer))),
      );
      if (!there.task) {
        yield* settled(undefined);
        return thereResult(there);
      }
      const { id, status } = there.task;
      return yield* restore(followedThere(computer, id, status, turns)).pipe(
        Effect.onExit((exit) =>
          Exit.isSuccess(exit)
            ? settled(undefined)
            : Cause.hasInterruptsOnly(exit.cause)
              ? Effect.flatMap(cancelledThere(computer, id), settled)
              : settled(unknownThere(computer)),
        ),
      );
    }),
  );

/**
 * The task `id` on `computer`, read held until it ends (`AGENTS.md`,
 * Upstream load: a long poll, one read at a time, asked again once a read
 * says it still goes on, never sooner than `FOLLOW_GAP_MS` after the last
 * began, and after a failure with nothing answered, with backoff): its call's
 * own end there. While it waits for the person there, this call is waiting
 * here too.
 */
const followedThere = (
  computer: Named,
  id: string,
  first: "running" | "waiting",
  turns: PersonTurns,
) =>
  Effect.gen(function* () {
    const main = yield* MainRequests;
    let status = first;
    if (status === "waiting") turns("asking");
    while (true) {
      const began = yield* Clock.currentTimeMillis;
      // Since when its reads have gone unanswered on end, while they have.
      let unanswered: number | undefined;
      const read = yield* main
        .computerTool(
          computer.id,
          { tool: MATTER_TOOLS.task, input: { task: id }, waitMs: TASK_READ_MS },
          TASK_READ_MS + HEADROOM_MS,
        )
        .pipe(
          Effect.catch((failure) =>
            Effect.flatMap(Clock.currentTimeMillis, (now) => {
              if (!passing(failure)) return Effect.fail(failure);
              unanswered ??= now;
              return now - unanswered >= UNANSWERED_MS
                ? Effect.fail(new TaskThereUnanswered({ computer: computer.name }))
                : Effect.fail(failure);
            }),
          ),
          Effect.retry({ while: passing, schedule: FOLLOW_BACKOFF }),
        );
      if (!read.task) return thereResult(namedThere(computer, read));
      // Asked there and answered: it runs again until it ends or asks again.
      if (read.task.status !== status)
        turns(read.task.status === "waiting" ? "asking" : "confirmed");
      status = read.task.status;
      const since = (yield* Clock.currentTimeMillis) - began;
      if (since < FOLLOW_GAP_MS) yield* Effect.sleep(Duration.millis(FOLLOW_GAP_MS - since));
    }
  });

/** `matter_quark_call` on `computer` for `caller`: answered there, or, where
 * it goes on there as a task, a task of this computer's that names it,
 * which `matter_task` and `matter_task_cancel` read and cancel here as any
 * other: its end is that task's end there. */
export const quarkCallThere = (
  computer: Named,
  input: { readonly quark: string; readonly operation: string; readonly input?: unknown },
  caller: Caller,
) =>
  Effect.gen(function* () {
    const tasks = yield* Tasks;
    const outcome = yield* tasks.answer(
      {
        owner: { id: input.quark, title: `${input.quark} on ${computer.name}` },
        tool: input.operation,
        caller,
      },
      (turns, stop) => calledThere(computer, MATTER_TOOLS.quarkCall, input, turns, stop),
      UNBOUNDED_HERE,
    );
    return toolResult(outcome);
  });

/** Rewrites a successful remote install reply's `reach` so the asking agent
 * sees the exact `on` computer name to pass to `matter_quark_call`. */
const withInstallReach = (computer: Named, result: CallToolResult): CallToolResult => {
  const [first, ...rest] = result.content;
  if (result.isError || first?.type !== "text") return result;
  try {
    const parsed: unknown = JSON.parse(first.text);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      ("ok" in parsed && parsed.ok === false)
    )
      return result;
    const quark = parsed as Record<string, unknown>;
    if (quark.running === true && Array.isArray(quark.tools) && quark.tools.length > 0) {
      return {
        ...result,
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({
              ...quark,
              reach: `Call them with ${MATTER_TOOLS.quarkCall} and on ${JSON.stringify(computer.name)}.`,
            }),
          },
          ...rest,
        ],
      };
    }
  } catch {
    // Non-JSON text: return as-is.
  }
  return result;
};

/** An install (`matter_quark_install` or `matter_quark_install_folder`) on
 * `computer` for `caller`: asks the person on `computer`'s card and, as a
 * task there, becomes a task of `caller`'s here that follows and cancels it. */
export const installThere = (
  computer: Named,
  tool: typeof MATTER_TOOLS.quarkInstall | typeof MATTER_TOOLS.quarkInstallFolder,
  input: unknown,
  caller: Caller,
) =>
  Effect.gen(function* () {
    const tasks = yield* Tasks;
    const outcome = yield* tasks.answer(
      {
        owner: { id: MATTER_REQUESTER.id, title: `Matter on ${computer.name}` },
        tool,
        caller,
        effect: "write",
      },
      (turns, stop) =>
        Effect.map(calledThere(computer, tool, input, turns, stop), (result) =>
          withInstallReach(computer, result),
        ),
      UNBOUNDED_HERE,
    );
    return toolResult(outcome);
  });

/** `matter_screenshot` on `computer`: taken under `computer`'s own "Let agents
 * see Matter's windows" switch, returning that computer's windows or the same
 * coded refusal naming `computer`. */
export const screenshotThere = (computer: Named, id: string | undefined) =>
  Effect.map(
    askedThere(
      computer,
      MATTER_TOOLS.screenshot,
      id === undefined ? {} : { id },
      SCREENSHOT_THERE_MS,
    ),
    (answer) => {
      const result = thereResult(answer);
      if (codedFailureIn(result)?.code === "SCREENSHOT_DISABLED")
        return failureContent(
          refusal({
            ok: false,
            code: "SCREENSHOT_DISABLED",
            message: `The person turned off seeing Matter's windows on ${computer.name}.`,
            guidance: `Ask them to turn “${SEE_WINDOWS.title}” back on in Settings → Allowed actions on ${computer.name}, then look again: only Matter draws a quark's window as the person sees it.`,
          }),
        );
      return result;
    },
  );
