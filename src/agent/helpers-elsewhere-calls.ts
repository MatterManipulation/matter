import { randomBytes } from "node:crypto";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { REMOVE_ASK_MS, REMOVE_SETTLE_MS } from "../contract/computers.ts";
import type { FollowedRecord } from "../home/helpers-elsewhere.ts";
import type { HelperElsewhere } from "../sdk/agent-entries.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { sameConversation } from "../sdk/conversations.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import type { HelperParent } from "./helpers.ts";
import {
  type ElsewhereDeps,
  type HelpersElsewhereCore,
  resultOf,
  type Starter,
  sendAnswerOf,
  sendCall,
  startAnswerOf,
  treeCall,
} from "./helpers-elsewhere.ts";
import { SubagentNotWorking, SubagentUnknown } from "./subagent-failures.ts";
import { failedWith, type subagentInput } from "./subagents.ts";
import type { HelperRow } from "./turns.ts";

// What this computer's agents do to their helpers on other computers: a
// start, and each tool that reaches one by the address its row recorded
// (`helpers-elsewhere.ts` follows them).

class ElsewhereUnreadable extends matterFailure<ElsewhereUnreadable>()(
  "SUBAGENTS_ELSEWHERE_UNREADABLE",
  {
    message: "Matter can't read its list of subagents on other computers, so it starts none there.",
    agentGuidance: "Start it on this computer, or tell the person.",
  },
) {}

/** A helper of a tree on another computer, as its row in a starter's
 * journal records it: its address, its row, and the record of its call. */
export interface FarRow {
  readonly far: HelperElsewhere;
  readonly call: string;
  /** Who started it: the conversation whose journal holds its row. */
  readonly starter: Starter;
}

type StartInput = typeof subagentInput.Type;

/** How long a removal waits for the starts and messages admitted before it. */
const REMOVE_SETTLE = Duration.millis(REMOVE_SETTLE_MS);

/** How long a removal gives the computer to hear its helpers close. */
const REMOVE_ASK = Duration.millis(REMOVE_ASK_MS);

export const makeElsewhereCalls = (core: HelpersElsewhereCore, deps: ElsewhereDeps) => {
  /** A start on computer `on`: this computer makes its ID and keeps it in
   * the index before anything else, so every follow names it from then; then
   * its row; then that computer is asked to start it under that ID
   * (`HelpersElsewhere.askStart`). Unanswered, the row says so and the
   * follow learns whether it started. */
  const start = Effect.fn("HelpersElsewhere.start")(function* (
    starter: Starter,
    from: HelperParent,
    input: StartInput,
    on: { readonly id: string; readonly name: string; readonly device: string },
    record: Effect.Effect<string>,
  ) {
    yield* core.loaded;
    if (core.unreadable()) return failedWith(new ElsewhereUnreadable());
    return yield* core
      .admitting(core.lineOf(on.id), on.name, admitted(starter, from, input, on, record))
      .pipe(Effect.catch((refused) => Effect.succeed(failedWith(refused))));
  });

  /** A start admitted: its record, its row, then its ask. */
  const admitted = Effect.fn("HelpersElsewhere.admitted")(function* (
    starter: Starter,
    from: HelperParent,
    input: StartInput,
    on: { readonly id: string; readonly name: string; readonly device: string },
    record: Effect.Effect<string>,
  ) {
    const call = yield* record;
    // Its `on` was this tool's, its folder is the origin's, and `shared` is
    // the one isolation there.
    const { on: _on, folder, isolation: _isolation, ...given } = input;
    const followed: FollowedRecord = {
      helper: randomBytes(16).toString("hex"),
      computer: on.id,
      name: on.name,
      device: on.device,
      starter,
      call,
      ...(input.access ? { access: input.access } : {}),
      unanswered: true,
    };
    const line = core.lineOf(on.id);
    // Its start is under way before any follow names it: a `gone` for it
    // meanwhile asks nothing again.
    line.asking.add(followed.helper);
    // As many as a follow names: past it, none starts.
    const admitted = yield* Effect.result(core.admit(followed));
    if (Result.isFailure(admitted)) {
      line.asking.delete(followed.helper);
      return failedWith(admitted.failure);
    }
    yield* core.follow(line);
    const row: HelperRow = {
      helper: core.addressOf(followed),
      description: input.description,
      state: "running",
    };
    if (!(yield* from.session.helperRow(call, row))) {
      line.asking.delete(followed.helper);
      yield* core.drop(new Set([followed.helper]));
      return failedWith(new SubagentUnknown({ words: `The subagent didn't start on ${on.name}` }));
    }
    const asked = yield* core.askStart(followed, { input: given, folder });
    if (Result.isSuccess(asked)) return startAnswerOf(asked.success, on.name);
    // Asked, and maybe started: the follow says which.
    if (asked.failure.code === "COMPUTER_DIDNT_ANSWER")
      return {
        text: `${on.name} didn't answer, so whether "${input.description}" started there isn't known: Matter tells you as soon as it does. Read it with ${MATTER_TOOLS.subagentRead} before you start another.`,
        failed: false,
      };
    return failedWith(asked.failure);
  });

  /** The record of a helper there a tool reaches: the index's while it is
   * open, else one made again from its row, for a message that gives it work. */
  const followedOf = (far: FarRow): FollowedRecord =>
    core.recordOf(far.far.helper) ?? {
      helper: far.far.helper,
      computer: far.far.on.id,
      name: far.far.on.name,
      device: far.far.on.device,
      starter: far.starter,
      call: far.call,
    };

  /** A message to it, there: it is followed again from now, as it works again. */
  const send = Effect.fn("HelpersElsewhere.send")(function* (far: FarRow, message: string) {
    yield* core.loaded;
    if (core.unreadable()) return failedWith(new ElsewhereUnreadable());
    const followed = followedOf(far);
    return yield* core
      .admitting(core.lineOf(followed.computer), followed.name, sendAdmitted(followed, message))
      .pipe(Effect.catch((refused) => Effect.succeed(failedWith(refused))));
  });

  /** A message admitted: held, and named again where it was let go (it
   * rested), then sent. Its line decides who rests (`messageAdmitted`,
   * `messageAnswered`): while any message to it is on its way it is never
   * let go; once the last is answered, one taken (or that may have arrived)
   * keeps it followed until that computer says where it stands after them,
   * and with none taken one that rested rests again. */
  const sendAdmitted = Effect.fn("HelpersElsewhere.sendAdmitted")(function* (
    followed: FollowedRecord,
    message: string,
  ) {
    const line = core.lineOf(followed.computer);
    // Held, and named again where it rested: until the message is answered,
    // what any follow says of it is from before it, and lets nothing go.
    const admitted = yield* Effect.result(core.messageAdmitted(line, followed));
    if (Result.isFailure(admitted)) return failedWith(admitted.failure);
    yield* core.follow(line);
    const asked = yield* Effect.result(
      deps.ask(
        followed.computer,
        sendCall(followed.helper, message, yield* core.boundOf(line, followed)),
      ),
    );
    const result = Result.isSuccess(asked)
      ? sendAnswerOf(asked.success, followed.name)
      : failedWith(asked.failure);
    const mayHaveArrived =
      Result.isFailure(asked) && asked.failure.code === "COMPUTER_DIDNT_ANSWER";
    // Held until answered, it was never let go: Working has a follow behind it.
    if (!result.failed) yield* core.writeRow(followed, (row) => ({ ...row, state: "running" }));
    yield* core.messageAnswered(line, followed.helper, !result.failed || mayHaveArrived);
    yield* core.ring(line);
    return result;
  });

  /** One of the tools that only read or answer, there. */
  const reach = Effect.fn("HelpersElsewhere.reach")(function* (
    far: FarRow,
    tool: typeof MATTER_TOOLS.subagentRead | typeof MATTER_TOOLS.subagentAnswer,
    input: Record<string, unknown>,
  ) {
    const asked = yield* Effect.result(
      deps.ask(far.far.on.id, treeCall(tool, far.far.helper, input)),
    );
    return Result.isSuccess(asked) ? resultOf(asked.success) : failedWith(asked.failure);
  });

  /** Stop, there: asked at once, else kept for the next follow that reaches
   * it, its row saying so meanwhile. */
  const stop = Effect.fn("HelpersElsewhere.stop")(function* (far: FarRow) {
    // Ended as far as this computer took it, it is asked all the same: it
    // may work again there, and that computer says whether it does.
    const followed = core.recordOf(far.far.helper);
    if (!followed)
      return failedWith(
        new SubagentNotWorking({
          words: "That subagent isn't working",
          agentHint: "Its answer may be on its way as a message.",
        }),
      );
    const asked = yield* Effect.result(
      deps.ask(
        followed.computer,
        treeCall(MATTER_TOOLS.subagentStop, followed.helper, { subagent: followed.helper }),
      ),
    );
    if (Result.isSuccess(asked)) return resultOf(asked.success);
    yield* core.update(followed.helper, (each) => ({ ...each, stop: true }));
    const line = core.lineOf(followed.computer);
    yield* core.note(line, () => undefined);
    yield* core.follow(line);
    return {
      text: `${followed.name} didn't take the stop now (${asked.failure.message}): it goes with Matter's next word to it, and its row says so until then.`,
      failed: false,
    };
  });

  /** A question one of them asked, answered there by its starter's agent. */
  const answer = Effect.fn("HelpersElsewhere.answer")(function* (
    starter: Starter,
    question: string,
    input: { readonly question: string; readonly answers: unknown },
  ) {
    for (const [computer, line] of core.lines()) {
      const helper = line.questions.get(question);
      const followed = helper === undefined ? undefined : core.recordOf(helper);
      // Its starter's own to answer, as a helper's here is.
      if (!followed || !sameConversation(core.starterOf(followed), starter)) continue;
      const asked = yield* Effect.result(
        deps.ask(computer, treeCall(MATTER_TOOLS.subagentAnswer, followed.helper, input)),
      );
      if (Result.isFailure(asked)) return failedWith(asked.failure);
      const result = resultOf(asked.success);
      // Kept until an answer is taken: a refused one is answered again.
      if (!result.failed) line.questions.delete(question);
      return result;
    }
    return undefined;
  });

  /**
   * What the person did to a computer in Settings → Connections, for the
   * helpers there: how many are open (`count`); `stop` before it is
   * removed, one follow naming none, so every tree there closes, and their
   * rows end; `off`, the follow ends and their rows say so; `on`, followed
   * again, reconciled first; `removed`, Remove is over and admission opens
   * again to what this computer's record says. Answers how many were open there.
   */
  const act = Effect.fn("HelpersElsewhere.act")(function* (
    computer: string,
    what: "count" | "stop" | "removed" | "off" | "on",
  ) {
    const open = core.openOn(computer);
    const line = core.lineOf(computer);
    switch (what) {
      case "count":
        break;
      case "off":
        line.off = true;
        yield* core.ring(line);
        yield* core.note(line, () => "off");
        break;
      case "on":
        line.off = false;
        yield* core.wake(line);
        yield* core.follow(line);
        break;
      case "stop":
        return yield* remove(computer, line);
      // Remove is over, the computer forgotten here or kept: what this
      // computer held of its line goes with it (Remove let go of every
      // helper there), so one added again is a new line; whether it is off,
      // where it is kept, is the server's to say at each ask.
      case "removed":
        core.forgetLine(computer);
        break;
    }
    return open.length;
  });

  /** Its helpers there before the computer is removed here: nothing new is
   * admitted from now; what was admitted before ends first, so none slips
   * past the follow naming none; then that follow, and their rows end. */
  const remove = Effect.fn("HelpersElsewhere.remove")(function* (
    computer: string,
    line: ReturnType<HelpersElsewhereCore["lineOf"]>,
  ) {
    line.removing = true;
    yield* core.settle(line, REMOVE_SETTLE);
    // Every helper named there is followed: those that rest left the index.
    const open = core.openOn(computer);
    // Nothing named there: nothing to tell it.
    if (open.length > 0) {
      line.off = true;
      // One follow naming none closes every tree there, given a few
      // seconds: a computer that is away doesn't hold its removal.
      const reached = yield* core.withWire(
        line,
        deps.ask(computer, { kind: "follow", truth: { helpers: [], waitMs: 0 } }).pipe(
          Effect.timeoutOption(REMOVE_ASK),
          Effect.map(Option.isSome),
          Effect.orElseSucceed(() => false),
        ),
      );
      if (reached)
        yield* core.endAll(
          open,
          "stopped",
          (record) => `Stopped: ${record.name} was removed here.`,
          "removed",
        );
      else
        yield* core.endAll(
          open,
          "failed",
          (record) => `Removed here while ${record.name} didn't answer: it may go on there.`,
          "removed",
          (record: FollowedRecord) => `The subagent on ${record.name} is followed no more`,
        );
      yield* core.drop(new Set(open.map((each) => each.helper)));
      for (const record of open) core.forget(line, record.helper);
      line.off = false;
    }
    // Admission stays closed until Remove is over (`removed`): the computer
    // is still listed here while this one's pairing there ends.
    return open.length;
  });

  return { start, send, reach, stop, answer, act };
};
