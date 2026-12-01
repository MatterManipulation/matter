import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type { HelpersDeps } from "../src/agent/helpers.ts";
import type { ComputerAsk } from "../src/agent/protocol.ts";
import {
  type ComputerHelpersAnswer,
  type ComputerToolAnswer,
  type FollowedHelper,
  HELPER_GONE,
  type HelperStanding,
  type HelperTold,
} from "../src/contract/computer-agents.ts";
import { type CodedFailure, matterFailureOf } from "../src/sdk/coded-error.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";

/** How the other computer answers now: as it should, never reached
 * (surely nothing done), or reached and silent (maybe done). */
export type Away = "unreachable" | "silent" | "unpaired" | "held" | undefined;

/** One helper there, by this computer's ID for it: where it stands, what
 * its starter was told and X hasn't taken, and whether X's follow closed it. */
interface There {
  standing: Omit<HelperStanding, "id">;
  told: HelperTold[];
  closed: boolean;
}

/**
 * Another computer as X's agent process asks it through main: helpers kept
 * by X's ID, each where it stands and what its starter was told; each
 * follow recorded with the truth it carried, answered at once when a helper
 * differs from what X holds, else held until a change comes. It never
 * sleeps: a held follow is answered by the next change, or interrupted.
 */
export function fakeComputer(id: string) {
  const helpers = new Map<string, There>();
  const follows: { helpers: readonly FollowedHelper[]; waitMs: number }[] = [];
  const tools: { tool: string; helper?: string; input: unknown; origin?: unknown }[] = [];
  let changed = Deferred.makeUnsafe<void>();
  let away: Away;
  /** How many follows are under way at once, at most, ever. */
  let underWay = 0;
  let mostAtOnce = 0;
  /** What the next start does before it answers, as the test needs. */
  let onStart: ((helper: string) => Effect.Effect<void>) | undefined;
  /** Starts answered by silence though done: a lost answer. */
  let lostAnswers = 0;
  /** Answers to a question refused for their fields. */
  let answerRefusals = 0;
  /** Starts refused there, as its start tool refuses one: a coded result. */
  let startRefusal: { code: string; message: string } | undefined;
  /** Follows answered with nothing after their wait. */
  let quiet = 0;
  /** A fault there: every follow answered at once, with nothing. */
  let atOnce = false;
  /** The next follow is held until something changes, then answered with
   * what it would have answered as it arrived: an answer in flight across a
   * change. */
  let staleOnce = false;
  let count = 0;

  /** Changes `helper` there, a held follow hearing it. */
  const change = (helper: string, then: (there: There) => void) =>
    Effect.suspend(() => {
      const there = helpers.get(helper);
      if (!there) throw new Error(`No helper ${helper} there`);
      then(there);
      const was = changed;
      changed = Deferred.makeUnsafe<void>();
      return Deferred.succeed(was, undefined);
    });
  const tell = (there: There, told: HelperTold) => {
    there.told.push({ ...told, id: `c${++count}` });
  };
  /** It ends there: settled, and its starter told. */
  const ending = (
    helper: string,
    settled: NonNullable<There["standing"]["settled"]>,
    message: { text: string; data?: string },
    line?: string,
  ) =>
    change(helper, (there) => {
      there.standing = {
        ...there.standing,
        settled,
        asks: { approvals: 0, questions: [] },
      };
      tell(there, {
        id: "",
        kind: "ended",
        state: settled.state,
        ...(line === undefined ? {} : { line }),
        message,
      });
    });

  const refused = (code: string) => Effect.fail(matterFailureOf({ code, message: `Mac ${code}` }));

  const differs = (asked: readonly FollowedHelper[]): ComputerHelpersAnswer["helpers"] =>
    asked.flatMap((each): ComputerHelpersAnswer["helpers"][number][] => {
      const there = helpers.get(each.helper);
      if (!there)
        return each.seen === HELPER_GONE
          ? []
          : [{ helper: each.helper, standing: HELPER_GONE, told: [] }];
      const standing = { id: JSON.stringify(there.standing), ...there.standing };
      const at = each.taken === undefined ? -1 : there.told.findIndex((c) => c.id === each.taken);
      const told = there.told.slice(at + 1);
      return standing.id !== each.seen || told.length > 0
        ? [{ helper: each.helper, standing, told }]
        : [];
    });

  const follow = (truth: { helpers: readonly FollowedHelper[]; waitMs: number }) =>
    Effect.gen(function* () {
      follows.push(truth);
      // X's truth first: absence closes, what it took goes, a stop stops.
      const named = new Set(truth.helpers.map((each) => each.helper));
      for (const [helper, there] of helpers) if (!named.has(helper)) there.closed = true;
      for (const each of truth.helpers) {
        const there = helpers.get(each.helper);
        if (!there) continue;
        const at = each.taken === undefined ? -1 : there.told.findIndex((c) => c.id === each.taken);
        if (at >= 0) there.told = there.told.slice(at + 1);
        if (each.stop && !there.closed && !there.standing.settled)
          yield* ending(
            each.helper,
            { state: "stopped", summary: "Stopped" },
            { text: "The subagent stopped" },
          );
      }
      if (staleOnce) {
        staleOnce = false;
        const asItArrived = differs(truth.helpers);
        yield* Deferred.await(changed);
        return { helpers: asItArrived } satisfies ComputerHelpersAnswer;
      }
      // Held until something differs, or answered with nothing after its wait.
      const until = (yield* Clock.currentTimeMillis) + truth.waitMs;
      for (;;) {
        const now = differs(truth.helpers);
        if (now.length || truth.waitMs === 0 || atOnce)
          return { helpers: now } satisfies ComputerHelpersAnswer;
        const left = until - (yield* Clock.currentTimeMillis);
        if (left <= 0) {
          quiet++;
          return { helpers: [] } satisfies ComputerHelpersAnswer;
        }
        yield* Effect.raceFirst(Deferred.await(changed), Effect.sleep(Duration.millis(left)));
      }
    }).pipe(Effect.ensuring(Effect.sync(() => underWay--)));

  const tool = (ask: Extract<ComputerAsk, { kind: "tool" }>) =>
    Effect.gen(function* () {
      const { call } = ask;
      tools.push({
        tool: call.tool,
        ...("helper" in call ? { helper: call.helper } : {}),
        ...("origin" in call ? { origin: call.origin } : {}),
        input: call.input,
      });
      if ("origin" in call) {
        const helper = call.origin.helper;
        if (onStart) yield* onStart(helper);
        if (startRefusal)
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ bound: "decides", ok: false, ...startRefusal }),
              },
            ],
            isError: true,
          } satisfies ComputerToolAnswer;
        if (!helpers.has(helper)) {
          helpers.set(helper, {
            standing: {
              runs: { engine: "codex", access: "Read only" },
              asks: { approvals: 0, questions: [] },
            },
            told: [],
            closed: false,
          });
          yield* change(helper, () => {});
        }
        if (lostAnswers > 0) {
          lostAnswers--;
          return yield* refused("COMPUTER_DIDNT_ANSWER");
        }
        return { content: [{ type: "text", text: "Started" }] } satisfies ComputerToolAnswer;
      }
      if (call.tool === MATTER_TOOLS.subagentAnswer && answerRefusals > 0) {
        answerRefusals--;
        return {
          content: [{ type: "text", text: "INVALID_INPUT: answer its fields" }],
          isError: true,
        } satisfies ComputerToolAnswer;
      }
      if (call.tool === MATTER_TOOLS.subagentStop && "helper" in call) {
        yield* ending(call.helper, { state: "stopped" }, { text: "The subagent stopped" });
        return { content: [{ type: "text", text: "Stopped." }] } satisfies ComputerToolAnswer;
      }
      if (call.tool === MATTER_TOOLS.subagentSend && "helper" in call) {
        // A follow armed to answer as it arrived arrives first.
        for (let tries = 0; tries < 500 && staleOnce; tries++) yield* Effect.yieldNow;
        const there = helpers.get(call.helper);
        if (!there || there.closed)
          return {
            content: [{ type: "text", text: "SUBAGENT_CLOSED_HERE: closed here" }],
            isError: true,
          } satisfies ComputerToolAnswer;
        yield* change(call.helper, (now) => {
          const { settled: _settled, ...working } = now.standing;
          now.standing = working;
        });
      }
      return { content: [{ type: "text", text: `Did ${call.tool}` }] } satisfies ComputerToolAnswer;
    });

  const ask: HelpersDeps["elsewhere"]["ask"] = (computer, asked) =>
    Effect.suspend((): Effect.Effect<ComputerToolAnswer | ComputerHelpersAnswer, CodedFailure> => {
      if (computer !== id) return refused("COMPUTER_NOT_ADDED");
      if (away === "unreachable") return refused("COMPUTER_UNREACHABLE");
      if (away === "unpaired") return refused("COMPUTER_UNPAIRED");
      if (away === "silent") return refused("COMPUTER_DIDNT_ANSWER");
      // Reached, and never answering.
      if (away === "held") return Effect.never;
      if (asked.kind === "tool") return tool(asked);
      underWay++;
      mostAtOnce = Math.max(mostAtOnce, underWay);
      return follow(asked.truth);
    });

  return {
    id,
    ask,
    helpers,
    follows,
    tools,
    get mostAtOnce() {
      return mostAtOnce;
    },
    get quiet() {
      return quiet;
    },
    set away(now: Away) {
      away = now;
    },
    set onStart(then: ((helper: string) => Effect.Effect<void>) | undefined) {
      onStart = then;
    },
    loseAnswers(times: number) {
      lostAnswers = times;
    },
    set quietAtOnce(now: boolean) {
      atOnce = now;
    },
    /** The next follow answers, once something changed, as it would have on arrival. */
    answerNextAsItArrived() {
      staleOnce = true;
    },
    refuseAnswers(times: number) {
      answerRefusals = times;
    },
    set refuseStarts(refusal: { code: string; message: string } | undefined) {
      startRefusal = refusal;
    },
    /** The helper's work ends there, as its starter's agent would be told:
     * with the line its row reads, unless `line` is null. */
    end: (
      helper: string,
      text = 'Codex subagent "Build" answered',
      line: string | null = "All green.",
    ) =>
      ending(
        helper,
        { state: "done", summary: "All green", report: "All green." },
        { text, data: "All green." },
        line ?? undefined,
      ),
    /** It sends its starter an update while what it started goes on there. */
    update: (helper: string, words: string) =>
      change(helper, (there) => {
        there.standing = { ...there.standing, waits: true };
        tell(there, {
          id: "",
          kind: "ended",
          state: "done",
          waits: true,
          line: words,
          message: {
            text: 'Codex subagent "Build" sent an update; work it started is still running',
            data: words,
          },
        });
      }),
    /** What it started there ends, and nothing more is told: it settles done. */
    rests: (helper: string) =>
      change(helper, (there) => {
        const { waits: _waits, ...rest } = there.standing;
        there.standing = {
          ...rest,
          settled: { state: "done", summary: "Checked." },
          asks: { approvals: 0, questions: [] },
        };
      }),
    /** It asks its starter `question`, which waits on the person there too. */
    question: (helper: string, question: string) =>
      change(helper, (there) => {
        there.standing = {
          ...there.standing,
          asks: { ...there.standing.asks, questions: [...there.standing.asks.questions, question] },
        };
        tell(there, {
          id: "",
          kind: "question",
          message: {
            text: `Your subagent has a question (${question}).`,
            data: JSON.stringify({ question }),
          },
        });
      }),
    /** It is no longer kept there, as a tree pruned there. */
    forget: (helper: string) =>
      Effect.suspend(() => {
        helpers.delete(helper);
        const was = changed;
        changed = Deferred.makeUnsafe<void>();
        return Deferred.succeed(was, undefined);
      }),
    /** What waits on the person there for it now. */
    asks: (helper: string, approvals: number) =>
      change(helper, (there) => {
        there.standing = { ...there.standing, asks: { ...there.standing.asks, approvals } };
      }),
  };
}
