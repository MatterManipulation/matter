import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  AgentExists,
  AgentNotFound,
  AgentOptionUnavailable,
  QuestionGone,
} from "../agent/conversation-failures.ts";
import { engineChoice, engineSpec } from "../agent/engines.ts";
import { fixed, folderOf, startedAs } from "../agent/quark-session-descriptor.ts";
import { newAgentRecordId } from "../home/quark-agents.ts";
import type { Reachable } from "../quark-host/agent-address.ts";
import type { StampedAgentsRequest } from "../quark-host/agents-broker.ts";
import {
  MatterAgentNotChosen,
  MatterAgentNotThere,
  ToldAgentGone,
} from "../quark-host/input-failures.ts";
import { offers } from "../sdk/agent-choices.ts";
import type { AgentEntry, AgentJournal, AgentSnapshot } from "../sdk/agent-entries.ts";
import type { OwnAgentEvent } from "../sdk/agent-journal.ts";
import { repliedOf } from "../sdk/agent-questions.ts";
import { answerSchema } from "../sdk/agent-questions-schema.ts";
import { agentWords } from "../sdk/agent-stamp.ts";
import { type AgentState, MODEL_OPTION } from "../sdk/agent-state.ts";
import { AGENT_ENGINES } from "../sdk/agents.ts";
import { checked } from "../sdk/build/effects.ts";
import { matterFailureOf } from "../sdk/coded-error.ts";
import type { Problem } from "../sdk/errors.ts";
import { InvalidInput } from "../sdk/failures.ts";
import type {
  AgentRequest,
  PersonOptions,
  ScriptedAgent,
  ScriptedAgentMessage,
  ScriptedAgents,
} from "./api.ts";

/** The engines a runner's Matter offers: the four it ships, none of which runs. */
const scriptedEngines = () => AGENT_ENGINES.map((engine) => engineChoice(engine));

type Outcome = Extract<AgentEntry, { kind: "turn" }>["outcome"];
type Change = { readonly state?: AgentState; readonly entries?: readonly AgentEntry[] };

/** What a request of one of the quark's agents is, for the test's `refuseAgent`
 * and `agentWaits`: the op a test names, its key, and the engine an open asks. */
export const agentRequestOf = (request: StampedAgentsRequest): AgentRequest | undefined => {
  switch (request.op) {
    case "open":
      return {
        op: "open",
        key: request.key,
        ...(request.descriptor?.engine ? { engine: request.descriptor.engine } : {}),
      };
    case "get":
    case "fork":
    case "stop":
    case "answer-question":
    case "set-option":
    case "delete":
      return { op: request.op, key: request.key };
    case "switch-engine":
      return { op: request.op, key: request.key, engine: request.engine };
    case "send":
      return {
        op: request.message.from.kind === "person" ? "send" : "tell",
        key: request.key,
        id: request.message.id,
      };
    default:
      return undefined;
  }
};

/**
 * The quark's own agents under a runner, as main keeps them, without starting
 * an engine: recorded by main's own rules for a descriptor
 * (`quark-session-descriptor.ts`), each with a journal the test writes
 * (`news`, `working`, `finish`), which reaches the quark as main's news does.
 * A message the quark gives an agent goes into its running turn, or starts
 * one, which runs until the test ends it. `refuseAgent` is the test's word on
 * a request Matter would refuse, `matterAgent` on whether Matter's own agent
 * is there.
 */
export function scriptedAgents({
  installation,
  refuseAgent,
  matterAgent,
  engines,
  engineOptions,
}: Pick<PersonOptions, "refuseAgent" | "matterAgent" | "engines" | "engineOptions"> & {
  /** The quark's installation, whose agents these are. */
  readonly installation: string;
}) {
  const opened: ScriptedAgent[] = [];
  const messages: ScriptedAgentMessage[] = [];
  const deleted: string[] = [];
  const stopped: string[] = [];
  /** Each agent's life, by its key: what its address names. */
  const records = new Map<string, string>();
  const journals = new Map<string, AgentSnapshot>();
  /** Moves waiting for each agent's running turn to end, by its key. */
  const moves = new Map<string, { engine: AgentState["engine"]; model: string | undefined }>();
  /** Who hears each agent's news: the run, as main's news reaches it. */
  const listeners = new Set<(event: OwnAgentEvent) => void>();
  /** Who waits for the records to change (`until`). */
  const waiting = new Set<() => void>();
  const recorded = () => {
    for (const wake of [...waiting]) wake();
  };
  let seq = 0;
  let at = 0;
  const refused = (request: AgentRequest | undefined) => {
    const failure = request && refuseAgent?.(request);
    if (failure) throw matterFailureOf(failure);
  };
  const journal = (key: string): AgentSnapshot => {
    const now = journals.get(key);
    if (now) return now;
    const agent = opened.find((each) => each.key === key);
    return {
      seq: 0,
      state: {
        engine: agent?.engine ?? "claude",
        connection: "ready",
        running: false,
        settled: true,
        options: [],
        waiting: [],
        ...(agent?.access === "read" ? { readOnly: true } : {}),
      },
      entries: [],
    };
  };
  const tell = (event: OwnAgentEvent) => {
    for (const heard of listeners) heard(event);
  };
  /** `key`'s journal takes `change`, entries by their IDs, and the quark hears it. */
  const news = (key: string, change: Change) => {
    const before = journal(key);
    const entries = new Map(before.entries.map((entry) => [entry.id, entry]));
    for (const entry of change.entries ?? []) entries.set(entry.id, entry);
    const now = {
      seq: ++seq,
      state: change.state ?? before.state,
      entries: [...entries.values()],
    };
    journals.set(key, now);
    tell({ type: "change", key, change: { seq: now.seq, ...change } });
  };
  /** The turn `key` runs now, if any. */
  const running = (key: string) => {
    const { state, entries } = journal(key);
    if (state.settled) return undefined;
    const ended = new Set(entries.flatMap((entry) => (entry.kind === "turn" ? [entry.id] : [])));
    return entries.findLast(
      (entry): entry is Extract<AgentEntry, { kind: "start" }> =>
        entry.kind === "start" && !ended.has(entry.turn),
    )?.turn;
  };
  /** `key` starts a turn, with `entries` in it: answers the turn's ID. */
  const working = (key: string, entries: (turn: string) => AgentEntry[] = () => []) => {
    const turn = `turn-${++at}`;
    news(key, {
      state: { ...journal(key).state, running: true, settled: false },
      entries: [{ kind: "start", id: `start-${turn}`, at, turn }, ...entries(turn)],
    });
    return turn;
  };
  /** `key`'s running turn ends with `outcome`, its final reply `reply`. */
  const finish = (key: string, outcome: Outcome = "completed", reply?: string) => {
    const turn = running(key);
    if (!turn) throw new Error(`${key} runs no turn`);
    news(key, {
      state: { ...journal(key).state, running: false, settled: true },
      entries: [
        ...(reply
          ? [
              {
                kind: "reply" as const,
                id: `reply-${turn}`,
                at: ++at,
                turn,
                text: reply,
                final: true as const,
              },
            ]
          : []),
        { kind: "turn", id: turn, at: ++at, outcome } as AgentEntry,
      ],
    });
    const move = moves.get(key);
    moves.delete(key);
    if (move) moveTo(key, move);
  };
  /** A message as an agent takes it: into the turn it runs, or starting one. */
  const take = (
    key: string,
    id: string,
    from: Extract<AgentEntry, { kind: "message" }>["from"],
    text: string,
  ) => {
    const message = (turn: string): AgentEntry => ({
      kind: "message",
      id,
      at: ++at,
      from,
      text,
      delivery: { state: "accepted", turn },
    });
    const turn = running(key);
    if (turn) news(key, { entries: [message(turn)] });
    else working(key, (started) => [message(started)]);
  };
  /** The agent under `key`: recorded, or made from what was asked. */
  const agentOf = Effect.fn("scriptedAgent")(function* (
    key: string,
    asked: Extract<StampedAgentsRequest, { op: "open" }>["descriptor"],
    mustBeNew = false,
  ): Effect.fn.Return<ScriptedAgent, import("../sdk/coded-error.ts").CodedFailure> {
    if (asked && !opened.some((agent) => agent.key === key)) yield* folderOf(asked.folder);
    // Read after IO so concurrent first opens cannot create two records.
    const index = opened.findIndex((agent) => agent.key === key);
    const before = opened[index];
    if (mustBeNew && before) return yield* new AgentExists({ key });
    if (before && asked) {
      const { key: _key, origin, ...kept } = before;
      const descriptor = { ...asked, engine: asked.engine ?? kept.engine };
      yield* checked(() => fixed(kept, descriptor));
      const now = { key, ...startedAs(descriptor, kept), ...(origin ? { origin } : {}) };
      opened[index] = now;
      recorded();
      return now;
    }
    if (before) return before;
    if (!asked) return yield* new AgentNotFound({ key });
    // No model runs in this double; Claude is its declared default engine.
    const made = { key, ...asked, engine: asked.engine ?? "claude" };
    opened.push(made);
    if (!records.has(key)) records.set(key, newAgentRecordId());
    recorded();
    return made;
  });
  /** An option chosen as Matter checks it: one its engine offers, never its mode. */
  const choose = Effect.fn("scriptedChoice")(function* (key: string, id: string, value: string) {
    const { state } = journal(key);
    const option = (engineOptions?.[state.engine]?.options ?? []).find((each) => each.id === id);
    if (!(option && offers(option.values, value))) return yield* new AgentOptionUnavailable({});
    const shown = state.options.some((each) => each.id === id)
      ? state.options
      : [...state.options, option];
    news(key, {
      state: {
        ...state,
        options: shown.map((each) => (each.id === id ? { ...each, value } : each)),
      },
    });
    return undefined;
  });
  /** `key` goes on on `to`: its options are that engine's, with the model
   * asked for, and its journal has the move's line. */
  const moveTo = (key: string, to: { engine: AgentState["engine"]; model: string | undefined }) => {
    const { engineChoice: _done, ...state } = journal(key).state;
    // Named as Matter's journal names an engine.
    const author = (engine: AgentState["engine"]) => ({
      id: engine,
      name: engineSpec(engine).title,
    });
    news(key, {
      state: {
        ...state,
        engine: to.engine,
        options: (engineOptions?.[to.engine]?.options ?? []).map((each) =>
          each.id === MODEL_OPTION && to.model !== undefined ? { ...each, value: to.model } : each,
        ),
      },
      entries: [
        {
          kind: "switch",
          id: `switch-${++at}`,
          at,
          from: author(state.engine),
          to: author(to.engine),
        },
      ],
    });
    return undefined;
  };
  /** What had been told before, by the message's id: written once, as Matter writes it. */
  const told = new Set<string>();
  /** One request of the quark's agents, as main answers it. */
  const ask = Effect.fn("scriptedRequest")(function* (request: StampedAgentsRequest) {
    yield* checked(() => refused(agentRequestOf(request)));
    switch (request.op) {
      case "engines":
        return engines ?? scriptedEngines();
      case "options":
        return engineOptions?.[request.engine] ?? { options: [] };
      case "list":
        return opened.map(({ key, origin: _origin, ...descriptor }) => ({
          key,
          descriptor,
          engine: journal(key).state.engine,
        }));
      case "open": {
        yield* agentOf(request.key, request.descriptor);
        const { seq: at, state } = journal(request.key);
        return { seq: at, state };
      }
      case "get":
        yield* agentOf(request.key, undefined);
        return journal(request.key);
      case "fork": {
        const source = opened.find((agent) => agent.key === request.key);
        if (!source) return yield* new AgentNotFound({ key: request.key });
        const { key: _key, origin: _origin, ...descriptor } = source;
        const fork = yield* agentOf(request.into.key, { ...descriptor, ...request.into }, true);
        fork.origin = { from: request.key, turn: request.turn };
        return undefined;
      }
      case "answer-question": {
        yield* agentOf(request.key, undefined);
        const { state } = journal(request.key);
        const pending = state.waiting.find((each) => each.id === request.question);
        if (!(pending?.kind === "question" && pending.question)) return yield* new QuestionGone({});
        const decoded = Schema.decodeUnknownResult(answerSchema(pending.question.fields), {
          onExcessProperty: "error",
        })(request.answers);
        if (Result.isFailure(decoded))
          return yield* new InvalidInput({
            description: "The answer doesn't fit the question's fields.",
          });
        news(request.key, {
          state: {
            ...state,
            waiting: state.waiting.filter((each) => each.id !== request.question),
          },
          entries: [
            {
              kind: "asked",
              // Under the question's own ID, as Matter keeps it.
              id: request.question,
              at: Date.now(),
              turn: null,
              ...(pending.question.message === undefined
                ? {}
                : { message: pending.question.message }),
              reply: repliedOf(pending.question.fields, decoded.success),
              answeredBy: agentWords(request.by),
            },
          ],
        });
        return undefined;
      }
      case "stop":
        yield* agentOf(request.key, undefined);
        stopped.push(request.key);
        recorded();
        if (running(request.key)) finish(request.key, "cancelled");
        return undefined;
      case "delete": {
        yield* agentOf(request.key, undefined);
        deleted.push(request.key);
        opened.splice(
          opened.findIndex((agent) => agent.key === request.key),
          1,
        );
        journals.delete(request.key);
        moves.delete(request.key);
        // Opened again later, it is a new life.
        records.delete(request.key);
        recorded();
        return undefined;
      }
      case "set-option":
        yield* agentOf(request.key, undefined);
        return yield* choose(request.key, request.option, request.value);
      case "switch-engine": {
        yield* agentOf(request.key, undefined);
        const { state } = journal(request.key);
        // Its own engine drops a move still waiting; a model there is a pick.
        if (state.engine === request.engine) {
          moves.delete(request.key);
          if (state.engineChoice) {
            const { engineChoice: _dropped, ...rest } = state;
            news(request.key, { state: rest });
          }
          if (request.model !== undefined)
            return yield* choose(request.key, MODEL_OPTION, request.model);
          return undefined;
        }
        const move = { engine: request.engine, model: request.model };
        if (!running(request.key)) return moveTo(request.key, move);
        // As Matter does it: once the running turn ends.
        moves.set(request.key, move);
        news(request.key, {
          state: {
            ...state,
            engineChoice: { state: "pending", value: request.engine, when: "turn" },
          },
        });
        return undefined;
      }
      case "send":
        throw new Error("A message goes through `told`");
      default:
        return undefined;
    }
  });
  return {
    ask,
    /** A message for one of its agents: recorded, taken into its journal, and
     * answered for the test's script to answer in turn; nothing for an id
     * told before. */
    told: ({ key, message }: Extract<StampedAgentsRequest, { op: "send" }>) => {
      const person = message.from.kind === "person";
      refused({ op: person ? "send" : "tell", key, id: message.id });
      if (told.has(`${key}\0${message.id}`)) return undefined;
      told.add(`${key}\0${message.id}`);
      const record: ScriptedAgentMessage = {
        kind: "quark",
        key,
        text: message.text,
        ...(person ? { person: true as const } : {}),
      };
      take(key, message.id, person ? { kind: "person" } : { kind: "quark" }, message.text);
      messages.push(record);
      recorded();
      return record;
    },
    /** A tell to an agent by the address a call carried, as main answers
     * it: Matter's agent while there is one, and of quarks' agents only the
     * life of one this quark opened. Another installation's, or a key's
     * earlier life, is gone, never this one's. */
    tell: (to: Reachable, text: string): ScriptedAgentMessage => {
      if (to.kind === "matter" && matterAgent === false) throw new MatterAgentNotThere();
      if (to.kind === "matter" && matterAgent === "no-engine") throw new MatterAgentNotChosen();
      if (
        to.kind === "quark" &&
        (to.installation !== installation || records.get(to.key) !== to.record)
      )
        throw new ToldAgentGone();
      const record: ScriptedAgentMessage =
        to.kind === "matter" ? { kind: "matter", text } : { kind: "quark", key: to.key, text };
      messages.push(record);
      recorded();
      return record;
    },
    /** Hears each agent's news until the returned function is called. */
    hear: (heard: (event: OwnAgentEvent) => void) => {
      listeners.add(heard);
      return () => void listeners.delete(heard);
    },
    records,
    /** What a test reads of the quark's agents, and what it has them do. */
    agents: {
      opened,
      messages,
      deleted,
      stopped,
      until: (holds) =>
        Effect.callback<void>((resume) => {
          const check = () => {
            if (!holds({ opened, messages, deleted, stopped })) return;
            waiting.delete(check);
            resume(Effect.void);
          };
          waiting.add(check);
          check();
          return Effect.sync(() => void waiting.delete(check));
        }),
      journal: (key): AgentJournal => {
        const { state, entries } = journal(key);
        return { state, entries };
      },
      news: (key, change) => Effect.sync(() => news(key, change)),
      working: (key) => Effect.sync(() => working(key)),
      finish: (key, outcome, reply) => Effect.sync(() => finish(key, outcome, reply)),
      personWrites: (key, text) =>
        Effect.sync(() => take(key, `person-${++at}`, { kind: "person" }, text)),
      reopened: (key, problem?: Problem) =>
        Effect.sync(() => {
          if (problem) return tell({ type: "reopen-failed", key, problem });
          const now = { ...journal(key), seq: ++seq };
          journals.set(key, now);
          tell({ type: "reopened", key, snapshot: now });
        }),
    } satisfies ScriptedAgents,
  };
}
