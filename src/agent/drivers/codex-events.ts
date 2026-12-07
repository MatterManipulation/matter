import {
  agentName,
  diffsOf,
  failedTurn,
  NO_TOKENS,
  saidOf,
  sameTokens,
  sentUnder,
  summed,
  toolReport,
  usageOf,
} from "./codex-items.ts";
import {
  type Child,
  codexState,
  type Item,
  type ThreadSettings,
  type Turn,
} from "./codex-state.ts";

export { commandTitle } from "./codex-items.ts";

import type * as Schema from "effect/Schema";
import { CARD_META } from "../../sdk/cards.ts";
import { MATTER_SERVER } from "../../sdk/matter-names.ts";
import type { UnderCall } from "../protocol.ts";
import { codexPlanReached, codexPlanReset, codexQuota } from "../quota.ts";
import { parse } from "./codex-decode.ts";
import * as codex from "./codex-schemas.ts";
import {
  type EngineEvent,
  effortName,
  type McpApp,
  type QuestionRequest,
  questionWords,
  type SubagentRuns,
  type ToolReport,
  type TurnEnd,
} from "./engine.ts";
import { shownUnder } from "./under-call-join.ts";
/** Whose an event is: Matter's turn (`null` for the engine's own), and the
 * subagent's call when a subagent did it. */
export interface Owner {
  turn: string | null;
  parent?: string;
}
type SubagentState = Extract<
  EngineEvent,
  {
    kind: "subagent";
  }
>["state"];
/** What one of the engine's notifications means to Matter: its events, which
 * say when a turn starts and ends, and what they don't. */
export interface Taken {
  /** In order: a turn's `turn-started` comes before its work, and its
   * `turn-ended` after. */
  events: EngineEvent[];
  /** Codex's turns that completed, any thread's: nothing waits on them now. */
  closed?: string[];
  /** How the compaction Matter asked for ended, with the turn Codex ran it in. */
  compacted?:
    | {
        outcome: "done";
      }
    | {
        outcome: "failed";
        reason: string;
      };
}
const NOTHING: Taken = { events: [] };
/** Questions Codex asked without waiting, as one card by position: one with
 * options is a choice that takes the person's own words too, as Codex's own
 * answer box does; one without asks for words. */
function asyncQuestion(
  call: string,
  questions: NonNullable<codex.Items["agentMessage"]["questions"]>,
): QuestionRequest {
  return {
    kind: "agent",
    id: call,
    fields: questions.map(({ title, options }, index): QuestionRequest["fields"][number] => {
      const about = { key: `q${index}`, ...questionWords(undefined, title), required: true };
      return options?.length
        ? {
            ...about,
            kind: "choice",
            options: options.map((option) => ({ value: option, title: option })),
            own: true,
          }
        : { ...about, kind: "text" };
    }),
  };
}
/** Words as a message and a question are compared: trimmed, each run of
 * white space one space. */
const spoken = (text: string) => text.trim().replace(/\s+/g, " ");

/** What a message saying a question asked without waiting again would say:
 * each question's title, or the question's own text, Codex's words of it. */
const askedWords = (item: codex.Items["agentMessage"]): string[] => [
  ...(item.questions ?? []).map(({ title }) => spoken(title)),
  spoken(item.text),
];

/** Whether Codex couldn't reach its service: a connection that failed with
 * no HTTP status, so nothing answered. */
function unreachable({ codexErrorInfo }: codex.TurnError): boolean {
  const read = parse(codex.connectionFailure, codexErrorInfo);
  return read.success && Object.values(read.data).every((failed) => failed.httpStatusCode == null);
}
/** Several notifications' meaning, in order. */
function together(all: readonly Taken[]): Taken {
  const closed = all.flatMap((taken) => taken.closed ?? []);
  const compacted = all.find((taken) => taken.compacted)?.compacted;
  return {
    events: all.flatMap((taken) => taken.events),
    ...(closed.length > 0 ? { closed } : {}),
    ...(compacted ? { compacted } : {}),
  };
}
/**
 * One Codex session's correlation table, and what each of its app server's
 * notifications means as Matter's events. Pure: it holds the table and does
 * no I/O, so recorded sequences test it whole.
 *
 * Every event refers to what the table holds: a turn still running, a tool
 * call it saw start, a subagent whose spawn it saw. A notification naming
 * anything else is the engine's mistake, logged and dropped. A turn's text
 * and thoughts arrive as deltas, and the completed item adds only what the
 * deltas missed, so nothing is said twice.
 */
export class CodexEvents {
  private state = codexState();
  /** Questions asked without waiting, not yet put to the host. */
  private asked: QuestionRequest[] = [];

  constructor(
    /** The session's own thread; any other is a subagent's. */
    private root: string,
    /** The conversation's folder, used only for a step's displayed paths. */
    readonly folder: string,
    /** A new thread, which has spent nothing yet. */
    fresh: boolean,
    private log: (text: string) => void,
    /** The apps of its MCP servers' tools; what a subagent's thread runs on,
     * read from Codex, which sends no start of a subagent's thread; a model's
     * name in Codex's list; and where what is known only later is reported. */
    private host?: {
      appOf?(server: string, tool: string, found: (app: McpApp) => void): McpApp | undefined;
      readThread?(thread: string, receive: (settings: ThreadSettings) => EngineEvent[]): void;
      modelName?(id: string): string | undefined;
      late(event: EngineEvent): void;
    },
  ) {
    if (fresh) this.state.total = NO_TOKENS;
  }
  /** Matter sends a turn under `turn`, which is also its message's client ID. */
  starting(turn: string, prompt: "matter's" | "codex's" = "matter's"): void {
    this.state.pending = turn;
    this.state.sent.add(turn);
    if (prompt === "codex's") this.state.codexPrompts.add(turn);
  }
  /** The turn Matter sent never began: any turn that began meanwhile is the engine's own. */
  notStarting(turn: string): Taken {
    this.state.codexPrompts.delete(turn);
    return this.state.pending === turn ? this.settle(undefined, turn) : NOTHING;
  }
  /** Codex's answer to Matter's turn: its ID, which may arrive after the
   * turn's first notifications or before them. */
  begun(turn: string, codexTurn: string): Taken {
    if (this.state.pending === turn) return this.settle(codexTurn, turn);
    // Its message under Matter's client ID claimed it already.
    if (this.state.turns.get(codexTurn)?.matter !== turn)
      this.log(`Codex answered turn ${turn} with ${codexTurn}, which is another's`);
    return NOTHING;
  }
  /** Whose each turn that began while Matter's was on its way is, now that
   * Codex said which is Matter's (`claimed`; none when it never began): each
   * then means what it says, in the order it came. */
  private settle(claimed: string | undefined, matter: string): Taken {
    const taken: Taken[] = [];
    // While Matter's turn begins, none that replays is claimed as one of the
    // engine's own; with Matter's refused, any may be.
    if (claimed === undefined) this.state.pending = undefined;
    for (const [turn, [, ...after]] of this.state.unclaimed) {
      taken.push(this.beginTurn(turn, turn === claimed ? matter : null));
      for (const line of after) taken.push(this.handle(line.method, line.params));
    }
    this.state.unclaimed.clear();
    this.state.pending = undefined;
    if (claimed !== undefined && !this.state.turns.has(claimed))
      taken.push(this.beginTurn(claimed, matter));
    return together(taken);
  }
  private beginTurn(turn: string, matter: string | null): Taken {
    this.state.turns.set(turn, this.turn(this.root, matter));
    this.state.current = turn;
    if (matter === null) {
      if (this.state.asked && this.state.asked.turn === undefined) this.state.asked.turn = turn;
      return NOTHING;
    }
    this.state.byMatter.set(matter, turn);
    return { events: [{ kind: "turn-started", turn: matter }] };
  }
  /** A message Matter steers in under this client ID. */
  steering(message: string): void {
    this.state.sent.add(message);
  }
  /** Matter asked for a compaction (or the asking failed): the next turn
   * Codex begins of its own runs it. */
  compacting(asked: boolean): void {
    this.state.asked = asked ? { done: false } : undefined;
  }
  /** Codex's ID for Matter's turn while it runs. */
  codexTurnOf(turn: string): string | undefined {
    return this.state.byMatter.get(turn);
  }
  /** Whose a request in this thread and turn is; nothing once the turn ended. */
  ownerOf(thread: string, turnId: string): Owner | undefined {
    const turn = this.state.turns.get(turnId);
    if (!turn || turn.ended || turn.thread !== thread) return undefined;
    if (thread === this.root) return { turn: turn.matter };
    const child = this.state.children.get(thread);
    return child ? { turn: child.turn, parent: child.call } : undefined;
  }
  /** Whose a request in this thread is, when Codex named no turn. */
  ownerOfThread(thread: string): Owner | undefined {
    if (thread === this.root) return { turn: this.runningTurn() };
    const child = this.state.children.get(thread);
    return child ? { turn: child.turn, parent: child.call } : undefined;
  }
  /** What a tool call shows, while the table holds it. */
  toolOf(item: string): ToolReport | undefined {
    const known = this.state.items.get(item);
    return known?.kind === "tool" ? known.report : undefined;
  }
  /** The plan's limits as read whole. */
  limitsRead(read: Schema.Schema.Type<typeof codex.rateLimitsRead>): EngineEvent[] {
    for (const limit of [read.rateLimits, ...Object.values(read.rateLimitsByLimitId ?? {})])
      this.state.limits.set(limit.limitId, limit);
    return this.quotaNow();
  }
  take(method: string, params: unknown): Taken {
    const turn = this.mainTurnOf(method, params);
    const pending = this.state.pending;
    if (turn !== undefined && pending !== undefined) {
      const waiting = this.state.unclaimed.get(turn);
      if (waiting) {
        waiting.push({ method, params });
        return sentUnder(params, pending) ? this.settle(turn, pending) : NOTHING;
      }
      if (method === "turn/started" && !this.state.turns.has(turn)) {
        this.state.unclaimed.set(turn, [{ method, params }]);
        return NOTHING;
      }
    }
    return this.handle(method, params);
  }
  /** The main thread's turn a notification belongs to, when it names one. */
  private mainTurnOf(method: string, params: unknown): string | undefined {
    if (method === "turn/started" || method === "turn/completed") {
      const notice = parse(codex.turnRef, params);
      return notice.success && notice.data.threadId === this.root ? notice.data.turn.id : undefined;
    }
    const notice = parse(codex.turnScoped, params);
    return notice.success && notice.data.threadId === this.root ? notice.data.turnId : undefined;
  }
  private handle(method: string, params: unknown): Taken {
    const read = <T>(schema: Schema.Codec<T, unknown>): T | undefined => {
      const parsed = parse(schema, params);
      if (parsed.success) return parsed.data;
      this.log(`${method} came in a shape Matter can't read: ${parsed.error.message}`);
      return undefined;
    };
    const events = (list: EngineEvent[]): Taken => ({ events: list });
    switch (method) {
      case "turn/started": {
        const notice = read(codex.turnNotice);
        return notice ? this.turnStarted(notice) : NOTHING;
      }
      case "turn/completed": {
        const notice = read(codex.turnNotice);
        return notice ? this.turnCompleted(notice) : NOTHING;
      }
      case "item/started":
      case "item/completed": {
        const notice = read(codex.itemNotice);
        if (!notice) return NOTHING;
        const own = this.claim(notice);
        const work = this.item(notice, method === "item/completed");
        return { events: own ? [{ kind: "turn-started", turn: own }, ...work] : work };
      }
      case "item/agentMessage/delta": {
        const notice = read(codex.delta);
        return notice ? events(this.textDelta(notice)) : NOTHING;
      }
      case "item/reasoning/summaryTextDelta": {
        const notice = read(codex.summaryDelta);
        return notice ? events(this.thoughtDelta(notice)) : NOTHING;
      }
      case "item/commandExecution/outputDelta": {
        const notice = read(codex.delta);
        return notice ? events(this.outputDelta(notice)) : NOTHING;
      }
      case "item/fileChange/patchUpdated": {
        const notice = read(codex.patchUpdated);
        return notice ? events(this.patchUpdated(notice)) : NOTHING;
      }
      case "turn/plan/updated": {
        const notice = read(codex.planUpdated);
        const owner = notice && this.ownerOf(notice.threadId, notice.turnId);
        if (!notice || !owner) return NOTHING;
        const steps = notice.plan.map(({ step, status }) => ({
          content: step,
          status: status === "inProgress" ? ("in_progress" as const) : status,
        }));
        return events([{ ...owner, kind: "plan", steps }]);
      }
      case "thread/tokenUsage/updated": {
        const notice = read(codex.tokenUsage);
        return notice && notice.threadId === this.root ? events(this.tokens(notice)) : NOTHING;
      }
      case "account/rateLimits/updated": {
        const notice = read(codex.rateLimitsUpdated);
        if (!notice) return NOTHING;
        // An update replaces its limit's reading: only the account's details
        // may be missing from one, and Matter reads none of them.
        this.state.limits.set(notice.rateLimits.limitId, notice.rateLimits);
        return events(this.quotaNow());
      }
      // Codex's warnings and advisories speak of its own setup (settings,
      // files, features) in its developers' words: the log's, never the
      // person's, who acts on none of them in Matter.
      case "warning": {
        const notice = read(codex.warning);
        if (notice && (notice.threadId === null || notice.threadId === this.root))
          this.log(`Codex warned: ${notice.message}`);
        return NOTHING;
      }
      case "configWarning":
      case "deprecationNotice": {
        const notice = read(codex.advisory);
        if (notice)
          this.log(
            `Codex ${method}: ${notice.summary}${notice.details ? `: ${notice.details}` : ""}`,
          );
        return NOTHING;
      }
      case "model/rerouted": {
        const notice = read(codex.rerouted);
        return notice?.threadId === this.root
          ? events([
              {
                kind: "notice",
                text: `Codex moved this turn from ${notice.fromModel} to ${notice.toModel}.`,
                severity: "warning",
              },
            ])
          : NOTHING;
      }
      case "error": {
        // An error it retries is why the turn waits, its words the log's; one
        // it doesn't ends the turn, whose end says why.
        const notice = read(codex.errorNotice);
        if (!notice?.willRetry || notice.threadId !== this.root) return NOTHING;
        this.log(`Codex is retrying: ${saidOf(notice.error)}`);
        if (notice.turnId !== this.state.current) return NOTHING;
        return events([{ kind: "retrying", unreachable: unreachable(notice.error) }]);
      }
      default:
        return NOTHING;
    }
  }
  private turn(thread: string, matter: string | null): Turn {
    return { thread, matter, ended: false, counted: this.state.total !== undefined };
  }
  private runningTurn(): string | null {
    return (this.state.current && this.state.turns.get(this.state.current)?.matter) ?? null;
  }
  private dropped(what: string): EngineEvent[] {
    this.log(`dropped ${what}`);
    return [];
  }
  private turnStarted({ threadId, turn }: Schema.Schema.Type<typeof codex.turnNotice>): Taken {
    if (threadId !== this.root) {
      const child = this.state.children.get(threadId);
      if (!child) return { events: this.dropped(`turn ${turn.id} of a thread no subagent runs`) };
      if (child.state !== "running") child.parentTurn = this.state.current;
      this.state.turns.set(turn.id, this.turn(threadId, null));
      child.running = turn.id;
      return { events: this.subagentIs(child, "running") };
    }
    // Matter's own was claimed by Codex's answer; any other is the engine's.
    return this.state.turns.has(turn.id) ? NOTHING : this.beginTurn(turn.id, null);
  }
  private turnCompleted({ threadId, turn }: Schema.Schema.Type<typeof codex.turnNotice>): Taken {
    const known = this.state.turns.get(turn.id);
    if (!known || known.thread !== threadId)
      return { events: this.dropped(`the end of turn ${turn.id}, which never began`) };
    if (known.ended || turn.status === "inProgress") return NOTHING;
    known.ended = true;
    const closed = [turn.id];
    for (const [item, itemTurn] of this.state.itemTurns)
      if (itemTurn === turn.id) {
        this.state.items.delete(item);
        this.state.itemTurns.delete(item);
      }
    if (threadId !== this.root) {
      const child = this.state.children.get(threadId);
      if (child?.running === turn.id) child.running = undefined;
      const state =
        turn.status === "completed" ? "done" : turn.status === "failed" ? "failed" : "stopped";
      return { events: child ? this.subagentIs(child, state) : [], closed };
    }
    if (this.state.current === turn.id) this.state.current = undefined;
    const events: EngineEvent[] = [];
    if (this.state.compaction?.turn === turn.id) {
      events.push({ kind: "compaction", turn: known.matter, state: "failed", ...this.readings() });
      this.state.compaction = undefined;
    }
    if (this.state.asked?.turn === turn.id) {
      const compacted = this.state.asked.done
        ? ({ outcome: "done" } as const)
        : ({
            outcome: "failed",
            reason: turn.error
              ? saidOf(turn.error)
              : "Codex ended its compaction's turn without compacting",
          } as const);
      this.state.asked = undefined;
      return { events, closed, compacted };
    }
    if (known.matter === null) return { events, closed };
    this.state.byMatter.delete(known.matter);
    this.state.codexPrompts.delete(known.matter);
    const usage = known.counted && known.spent && usageOf(known.spent);
    const end: TurnEnd =
      turn.status === "completed"
        ? // A fork of it cuts its thread after this very turn (`thread/fork`'s `lastTurnId`).
          { outcome: "completed", ...(usage ? { usage } : {}), checkpoint: turn.id }
        : turn.status === "interrupted"
          ? { outcome: "cancelled", ...(usage ? { usage } : {}) }
          : failedTurn(
              turn.error,
              codexPlanReset([...this.state.limits.values()]),
              codexPlanReached([...this.state.limits.values()]),
            );
    events.push({ kind: "turn-ended", turn: known.matter, end });
    return { events, closed };
  }
  /** A turn the engine began itself becomes one Matter runs at its first
   * item Matter shows, as an answer to work that finished in the background
   * or to a message typed in another client. Never while one of Matter's is
   * on its way or running, and never for the compaction Matter asked for or
   * a turn that only compacts: those stay outside any turn. */
  private claim({
    threadId,
    turnId,
    item,
  }: Schema.Schema.Type<typeof codex.itemNotice>): string | undefined {
    const turn = this.state.turns.get(turnId);
    if (
      threadId !== this.root ||
      !turn ||
      turn.ended ||
      turn.matter !== null ||
      this.state.asked?.turn === turnId ||
      this.state.pending !== undefined ||
      this.state.byMatter.size > 0 ||
      item.type === "contextCompaction" ||
      !Object.hasOwn(codex.items, item.type)
    )
      return undefined;
    turn.matter = turnId;
    this.state.byMatter.set(turnId, turnId);
    return turnId;
  }
  private item(
    { threadId, turnId, item }: Schema.Schema.Type<typeof codex.itemNotice>,
    completed: boolean,
  ): EngineEvent[] {
    const type = item.type;
    if (!Object.hasOwn(codex.items, type)) return [];
    const owner = this.ownerOf(threadId, turnId);
    if (!owner) {
      // A subagent that outlives the turn that spawned it still reports its
      // end on that turn; transition its row instead of dropping the update.
      if (type === "subAgentActivity") {
        const turn = this.state.turns.get(turnId);
        if (turn?.ended && turn.thread === threadId) {
          const parsed = parse(codex.items.subAgentActivity, item);
          if (!parsed.success) {
            this.log(`a ${type} item came in a shape Matter can't read: ${parsed.error.message}`);
            return [];
          }
          if (parsed.data.kind === "completed" || parsed.data.kind === "interrupted")
            return this.subagentEnded(parsed.data, turnId);
        }
      }
      return this.dropped(`${type} ${item.id} of turn ${turnId}, which isn't running`);
    }
    const parsed = parse(codex.items[type as keyof typeof codex.items], item);
    if (!parsed.success) {
      this.log(`a ${type} item came in a shape Matter can't read: ${parsed.error.message}`);
      return [];
    }
    const known = { ...parsed.data, type } as codex.Item;
    this.state.itemTurns.set(known.id, turnId);
    switch (known.type) {
      case "userMessage":
        return this.userMessage(known, threadId, owner);
      case "agentMessage":
        return this.message(owner, known, completed, turnId);
      case "reasoning":
        return this.thought(owner, known.id, known.summary.join("\n\n"), completed);
      case "plan":
        return completed && this.first(known.id)
          ? [{ ...owner, kind: "proposal", id: known.id, text: known.text }]
          : [];
      case "contextCompaction":
        return threadId === this.root ? this.compacted(owner, known.id, turnId, completed) : [];
      case "subAgentActivity":
        return this.activity(owner, known, completed, threadId, turnId);
      case "collabAgentToolCall":
        return [
          ...this.tool(owner, known, completed, threadId),
          ...this.spawned(owner, known, turnId),
        ];
      default:
        return this.tool(owner, known, completed, threadId);
    }
  }
  /** Whether the table hasn't seen this item yet; it has from now on. */
  private first(id: string): boolean {
    if (this.state.items.has(id)) return false;
    this.state.items.set(id, { kind: "seen" });
    return true;
  }
  private userMessage(
    item: codex.Items["userMessage"],
    thread: string,
    owner: Owner,
  ): EngineEvent[] {
    if (thread !== this.root || !this.first(item.id)) return [];
    if (owner.turn !== null && this.state.codexPrompts.has(owner.turn)) return [];
    if (item.clientId !== null && this.state.sent.delete(item.clientId)) return [];
    const text = item.content.flatMap((part) =>
      part.type === "text" && part.text ? [part.text] : [],
    );
    return text.length > 0
      ? [{ kind: "remote-message", message: item.id, delta: text.join("\n") }]
      : [];
  }
  /** The questions Codex asked without waiting since the last call, each
   * once, for the host's card (`DriverHost.askAsync`). */
  questionsAsked(): QuestionRequest[] {
    return this.asked.splice(0);
  }
  private message(
    owner: Owner,
    item: codex.Items["agentMessage"],
    completed: boolean,
    turnId: string,
  ) {
    const turn = this.state.turns.get(turnId);
    let known = this.state.items.get(item.id);
    // A question asked without waiting is said once, by its card: its text,
    // Codex's own words of it, is never drawn as a reply.
    if (item.delivery === "async" && item.questions?.length) {
      if (!known) {
        known = { kind: "question", ended: false };
        this.state.items.set(item.id, known);
      }
      if (known.kind !== "question" || known.ended || !completed) return [];
      known.ended = true;
      this.asked.push(asyncQuestion(item.id, item.questions));
      if (turn) turn.questions = [...(turn.questions ?? []), ...askedWords(item)];
      return [];
    }
    if (!known) {
      known = {
        kind: "text",
        final: item.phase === "final_answer",
        said: "",
        ended: false,
        ...(turn?.questions ? { held: turn.questions } : {}),
      };
      this.state.items.set(item.id, known);
    }
    if (known.kind !== "text" || known.ended) return [];
    known.ended = completed;
    const events = this.text(owner, item.id, known, this.rest(item.id, known.said, item.text));
    if (!completed || known.held === undefined) return events;
    // Ended as no more than a question its card says: it was that question
    // again, and stays unsaid. Ended as less, it is what it said.
    if (known.held.includes(spoken(known.said))) {
      this.log(`${item.id} said again a question its card asks; it isn't drawn`);
      return [];
    }
    return this.released(owner, item.id, known);
  }
  private textDelta({ threadId, turnId, itemId, delta }: Schema.Schema.Type<typeof codex.delta>) {
    const owner = this.ownerOf(threadId, turnId);
    const known = this.state.items.get(itemId);
    if (!owner || known?.kind !== "text" || known.ended)
      return this.dropped(`text for message ${itemId}, which isn't being written`);
    return this.text(owner, itemId, known, delta);
  }
  private text(
    owner: Owner,
    message: string,
    known: Item & {
      kind: "text";
    },
    delta: string,
  ) {
    if (!delta) return [];
    known.said += delta;
    // While it says no more than a question its card asks, it waits; once it
    // says something else, all of it goes.
    if (known.held !== undefined)
      return known.held.some((words) => words.startsWith(spoken(known.said)))
        ? []
        : this.released(owner, message, known);
    return [
      { ...owner, kind: "text", message, delta, ...(known.final ? { final: true } : {}) },
    ] satisfies EngineEvent[];
  }
  /** A held message's words so far, all at once, after which it streams. */
  private released(owner: Owner, message: string, known: Item & { kind: "text" }) {
    known.held = undefined;
    return known.said
      ? ([
          {
            ...owner,
            kind: "text",
            message,
            delta: known.said,
            ...(known.final ? { final: true } : {}),
          },
        ] satisfies EngineEvent[])
      : [];
  }
  private thought(owner: Owner, id: string, full: string, completed: boolean): EngineEvent[] {
    let known = this.state.items.get(id);
    if (!known) {
      known = { kind: "thought", said: "", part: 0, ended: false };
      this.state.items.set(id, known);
    }
    if (known.kind !== "thought" || known.ended) return [];
    known.ended = completed;
    const delta = this.rest(id, known.said, full);
    if (!delta) return [];
    known.said += delta;
    return [{ ...owner, kind: "thought", message: id, delta }];
  }
  private thoughtDelta(notice: Schema.Schema.Type<typeof codex.summaryDelta>): EngineEvent[] {
    const { threadId, turnId, itemId, summaryIndex } = notice;
    const owner = this.ownerOf(threadId, turnId);
    const known = this.state.items.get(itemId);
    if (!owner || known?.kind !== "thought" || known.ended)
      return this.dropped(`a thought for ${itemId}, which isn't being written`);
    // The summary's parts join as paragraphs, as its completed item joins them.
    const breaks = summaryIndex !== known.part && known.said !== "";
    known.part = summaryIndex;
    const delta = `${breaks ? "\n\n" : ""}${notice.delta}`;
    known.said += delta;
    return [{ ...owner, kind: "thought", message: itemId, delta }];
  }
  /** What the completed text adds to what streamed. Text that went another
   * way than it streamed is the engine's mistake: what streamed stands. */
  private rest(id: string, said: string, full: string): string {
    if (full.startsWith(said)) return full.slice(said.length);
    this.log(`${id} completed as other text than it streamed`);
    return "";
  }
  private tool(owner: Owner, item: codex.Item, completed: boolean, thread: string): EngineEvent[] {
    const known = this.state.items.get(item.id);
    if (known && (known.kind !== "tool" || known.ended)) return [];
    // An item with no status of its own is running until it completes.
    const report: ToolReport = {
      status: completed ? "completed" : "in_progress",
      ...toolReport(item, this.folder),
    };
    if (item.type === "mcpToolCall") {
      // Its server's app, once known: reported later, with the result it has then.
      const app = this.host?.appOf?.(item.server, item.tool, (found) => {
        const now = this.state.items.get(item.id);
        const result = now?.kind === "tool" ? now.report.result : undefined;
        this.host?.late({
          ...owner,
          kind: "tool",
          call: item.id,
          report: { app: found, ...(result === undefined ? {} : { result }) },
        });
      });
      if (app) report.app = app;
    }
    this.state.items.set(item.id, {
      kind: "tool",
      report: { ...(known?.kind === "tool" ? known.report : {}), ...report },
      ended: completed,
    });
    const events: EngineEvent[] = [{ ...owner, kind: "tool", call: item.id, report }];
    // Only a call of Matter's own endpoint shows what main made: it is main's, never a server's.
    if (item.type !== "mcpToolCall" || item.server !== MATTER_SERVER) return events;
    const named = item.result?._meta?.[CARD_META];
    const shown = this.state.join.call(
      item.id,
      thread,
      typeof named === "string" ? named : undefined,
    );
    if (shown) events.push(shownUnder(item.id, shown));
    return events;
  }
  /** What main shows under a call of this session's: on the call its request
   * named, once Codex reported it as a call of Matter's endpoint in the
   * thread the request named, however late either comes; or else once the
   * call's result names it. Only this session's own notifications report a
   * call, in its own thread or a subagent's it saw spawned (`ownerOf`), so a
   * request naming another session's call waits until let go of, and never
   * joins. Another engine's call joins none. */
  underCall(shown: UnderCall): EngineEvent[] {
    const named = shown.call;
    if (named && named.engine !== "codex") {
      this.log(`what main shows named ${named.engine}'s call ${named.call}, not Codex's`);
      return [];
    }
    const call = this.state.join.join(shown, named && { call: named.call, where: named.thread });
    return call === undefined ? [] : [shownUnder(call, shown)];
  }
  private outputDelta({ threadId, turnId, itemId, delta }: Schema.Schema.Type<typeof codex.delta>) {
    const owner = this.ownerOf(threadId, turnId);
    const known = this.state.items.get(itemId);
    if (!owner || known?.kind !== "tool" || known.ended)
      return this.dropped(`output for ${itemId}, which isn't running`);
    return delta ? [{ ...owner, kind: "tool-output" as const, call: itemId, chunk: delta }] : [];
  }
  private patchUpdated({
    threadId,
    turnId,
    itemId,
    changes,
  }: Schema.Schema.Type<typeof codex.patchUpdated>) {
    const owner = this.ownerOf(threadId, turnId);
    const known = this.state.items.get(itemId);
    if (!owner || known?.kind !== "tool" || known.ended)
      return this.dropped(`a patch for ${itemId}, which isn't running`);
    const diffs = changes.flatMap(diffsOf);
    known.report = { ...known.report, diffs };
    return [{ ...owner, kind: "tool" as const, call: itemId, report: { diffs } }];
  }
  /** A spawn's subagents, once it names their threads, with the model and
   * effort the spawn asked for, which their threads' own settings outrank. */
  private spawned(
    owner: Owner,
    item: codex.Items["collabAgentToolCall"],
    turnId: string,
  ): EngineEvent[] {
    if (item.tool === "sendInput") {
      for (const thread of item.receiverThreadIds) {
        const child = this.state.children.get(thread);
        if (child && child.state !== "running") child.parentTurn = turnId;
      }
      return [];
    }
    if (item.tool !== "spawnAgent") return [];
    return item.receiverThreadIds.flatMap((thread) => {
      if (!thread || this.state.children.has(thread)) return [];
      const child: Child = { call: item.id, turn: owner.turn, parentTurn: turnId };
      this.state.children.set(thread, child);
      this.readRuns(thread, child);
      return this.subagentIs(child, "running", {
        ...(item.prompt ? { description: item.prompt } : {}),
        runs: this.runsOf(item.model, item.reasoningEffort),
      });
    });
  }
  /** What a subagent's thread runs on, read once from Codex as it becomes
   * known, and reported late on its row. A read that fails leaves the row as
   * it is, and Matter's log says why. */
  private readRuns(thread: string, child: Child) {
    this.host?.readThread?.(thread, (settings) =>
      child.state === undefined
        ? []
        : [
            {
              kind: "subagent",
              call: child.call,
              state: child.state,
              runs: this.runsOf(settings.model, settings.reasoningEffort),
            },
          ],
    );
  }
  /** A Codex subagent's model and effort, each only when said, by Codex's names. */
  private runsOf(
    model: string | null | undefined,
    effort: string | null | undefined,
  ): SubagentRuns {
    return {
      engine: "codex",
      ...(model ? { model: this.host?.modelName?.(model) ?? model } : {}),
      ...(effort ? { effort: effortName(effort) } : {}),
    };
  }
  /** A subagent's life as its parent's thread reports it. Its start is the
   * call that made it; each later report is a state of that subagent. */
  private activity(
    owner: Owner,
    item: codex.Items["subAgentActivity"],
    completed: boolean,
    thread: string,
    turnId: string,
  ) {
    if (item.kind === "started") {
      const events = this.tool(owner, item, completed, thread);
      if (this.state.children.has(item.agentThreadId)) return events;
      const child: Child = { call: item.id, turn: owner.turn, parentTurn: turnId };
      this.state.children.set(item.agentThreadId, child);
      const name = agentName(item.agentPath);
      const said = this.subagentIs(child, "running", {
        ...(name ? { description: name } : {}),
        runs: { engine: "codex" },
      });
      this.readRuns(item.agentThreadId, child);
      return [...events, ...said];
    }
    if (!this.first(item.id)) return [];
    // A child interacting with the root thread names `this.root`, which is
    // never a child row: the root thread's state comes from its own turns.
    if (item.agentThreadId === this.root) return [];
    const child = this.state.children.get(item.agentThreadId);
    if (!child) return this.dropped(`news of subagent ${item.agentThreadId}, which never started`);
    if (item.kind === "interacted" && child.state !== "running") child.parentTurn = turnId;
    const state =
      item.kind === "completed" ? "done" : item.kind === "interrupted" ? "stopped" : "running";
    return this.subagentIs(child, state);
  }
  /** A late subagent completion or interruption reported on an already-ended turn. */
  private subagentEnded(
    item: Schema.Schema.Type<typeof codex.items.subAgentActivity>,
    turnId: string,
  ): EngineEvent[] {
    if (item.agentThreadId === this.root) return [];
    const child = this.state.children.get(item.agentThreadId);
    if (!child) return this.dropped(`news of subagent ${item.agentThreadId}, which never started`);
    if (item.kind === "interrupted") return this.subagentIs(child, "stopped");
    // Ignore a stale completion from an earlier turn once a follow-up has woken the child.
    if (child.parentTurn !== turnId) return [];
    if (child.state === "failed") return [];
    return this.subagentIs(child, "done");
  }
  /** The thread and turn of the subagent the call started, while its thread runs one. */
  subagentRunning(call: string):
    | {
        threadId: string;
        turnId: string;
      }
    | undefined {
    for (const [threadId, child] of this.state.children)
      if (child.call === call && child.running) return { threadId, turnId: child.running };
    return undefined;
  }
  /** The subagent's state, reported once each time it changes. */
  private subagentIs(
    child: Child,
    state: SubagentState,
    about: {
      description?: string;
      runs?: SubagentRuns;
    } = {},
  ): EngineEvent[] {
    if (child.state === state) return [];
    child.state = state;
    return [{ kind: "subagent", call: child.call, state, ...about }];
  }
  private compacted(owner: Owner, id: string, turn: string, completed: boolean): EngineEvent[] {
    if (!completed) {
      if (!this.first(id)) return [];
      this.state.compaction = {
        item: id,
        turn,
        trigger: this.state.asked?.turn === turn ? "manual" : "auto",
        ...(this.state.inContext !== undefined ? { before: this.state.inContext } : {}),
      };
      return [{ kind: "compaction", turn: owner.turn, state: "running", ...this.readings() }];
    }
    if (this.state.compaction?.item !== id) return [];
    const events: EngineEvent[] = [
      { kind: "compaction", turn: owner.turn, state: "done", ...this.readings() },
    ];
    if (this.state.asked?.turn === turn) this.state.asked.done = true;
    this.state.compaction = undefined;
    return events;
  }
  /** The running compaction's readings, each only once Codex gave it. */
  private readings() {
    const { trigger, before, after } = this.state.compaction ?? {};
    return {
      ...(trigger ? { trigger } : {}),
      ...(before !== undefined ? { before } : {}),
      ...(after !== undefined ? { after } : {}),
    };
  }
  private tokens({
    turnId,
    tokenUsage,
  }: Schema.Schema.Type<typeof codex.tokenUsage>): EngineEvent[] {
    const { total, last, modelContextWindow } = tokenUsage;
    const turn = this.state.turns.get(turnId);
    // A reading that repeats the total is no new request: it adds nothing.
    if (turn?.counted && !turn.ended && !sameTokens(total, this.state.total))
      turn.spent = summed(turn.spent, last);
    this.state.total = total;
    this.state.inContext = last.totalTokens;
    // A compaction's size after is the first reading taken while it runs.
    if (this.state.compaction?.turn === turnId) this.state.compaction.after = last.totalTokens;
    return modelContextWindow
      ? [{ kind: "usage", used: last.totalTokens, size: modelContextWindow }]
      : [];
  }
  private quotaNow(): EngineEvent[] {
    const reading = codexQuota({ rateLimits: [...this.state.limits.values()] });
    const said = JSON.stringify(reading);
    if (!reading || said === this.state.quota) return [];
    this.state.quota = said;
    return [{ kind: "quota", reading }];
  }
}
