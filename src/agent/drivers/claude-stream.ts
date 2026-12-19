import { randomUUID } from "node:crypto";
import type {
  FastModeDisabledReason,
  FastModeState,
  SDKAssistantMessage,
  SDKAssistantMessageError,
  SDKMessage,
  SDKPartialAssistantMessage,
  SDKResultMessage,
  SDKUserMessage,
  SlashCommand,
} from "@anthropic-ai/claude-agent-sdk";
import type { UnderCall } from "../protocol.ts";
import { claudeLimit, claudeQuota, claudeRefusal, type QuotaWindow, resetOfAll } from "../quota.ts";
import {
  type Block,
  type Call,
  causeOf,
  FAST_OFF,
  MAIN,
  MODEL_FAILURES,
  type Owner,
  type Sent,
  type StreamHost,
  type Subagent,
  SYNTHETIC_MODEL,
  type TurnFailure,
  turnEnd,
} from "./claude-stream-parts.ts";
import { readSystem } from "./claude-system.ts";
import {
  callReport,
  isMcpTool,
  mcpResult,
  resultReport,
  shownAsCall,
  TaskList,
  type ToolResult,
} from "./claude-tools.ts";
import { type EngineEvent, effortName, type ToolReport, type TurnEnd } from "./engine.ts";
import { shownUnder, UnderCallJoin } from "./under-call-join.ts";

export type { Owner, StreamHost } from "./claude-stream-parts.ts";

const CACHE_1H_MS = 60 * 60_000;
const CACHE_5M_MS = 5 * 60_000;

/** The HTTP status of a request the account may not make. */
const FORBIDDEN = 403;
/** Claude Code's word for the API failure an HTTP status is, for a result
 * that carries the status with no failure written before it. */
const STATUS_ERRORS: Partial<Record<number, SDKAssistantMessageError>> = {
  429: "rate_limit",
  529: "overloaded",
};

/** Client message uuids a Claude frame names as taken into its turn, whether
 * listed in `user_message_uuids` or carried alone in `user_message_uuid`. */
export function takenUuids(message: object): readonly string[] {
  if ("user_message_uuids" in message && Array.isArray(message.user_message_uuids))
    return message.user_message_uuids.filter((id): id is string => typeof id === "string");
  if ("user_message_uuid" in message && typeof message.user_message_uuid === "string")
    return [message.user_message_uuid];
  return [];
}

/**
 * Claude's stream, read into Matter's events: the one correlation table of a
 * session, fed every SDK message in order and told what Matter wrote. It
 * knows Matter's turns by the uuids their messages were sent with, which
 * the engine echoes or stamps on a turn's status, stream, assistant and
 * result frames (synthetic messages omit the replay echo); tool calls,
 * subagents and assistant messages by the engine's own IDs. Synchronous and
 * free of I/O, so tests feed it recorded sequences.
 */
export class ClaudeStream {
  /** The engine's session now: the one opened, or one it began since. */
  session: string | undefined;
  sent = new Map<string, Sent>();
  /** Every uuid Matter wrote in this session: a late replay echo of one
   * already acknowledged is still ours, never a remote client's message. */
  owned = new Set<string>();
  /** Matter's messages the engine has not yet acknowledged as taken in. */
  unechoed = new Set<string>();
  /** The turn the engine runs now, from its start (the echo of the message
   * that started it, or the first work the engine does with none running)
   * to the result that ends it. */
  running: string | undefined;
  stopping: string | undefined;
  /** Stop's receipt, until it is read: the turns that ended meanwhile wait
   * for it, since a steer still waiting may be one it took back rather than
   * a turn of its own, and so does everything after them, so Matter hears
   * a turn's end before the next one starts. */
  receipt: { held: ({ turn: string; end: TurnEnd } | { event: EngineEvent })[] } | undefined;
  calls = new Map<string, Call>();
  /** Cards main made, each waiting for the call it names. */
  join = new UnderCallJoin();
  subagents = new Map<string, Subagent>();
  /** Each assistant message's blocks, by the message's ID. */
  blocks = new Map<string, Block[]>();
  /** The message each thread is streaming now, by its parent call. */
  streaming = new Map<string, string>();
  nextBlock = 0;
  taskList = new TaskList();
  /** Each limit window's latest reading: an event reports some windows only. */
  windows = new Map<string, QuotaWindow>();
  compacting = false;
  /** The tasks Claude Code runs in the background now. */
  tasks: ReadonlySet<string> = new Set();
  /** Those of them it says were stopped: their ends wake no turn. */
  readonly stopped = new Set<string>();
  /** Those that ended and whose turn, which takes that up, is yet to begin:
   * Claude says nothing of it for seconds, then its first words. */
  readonly wakes = new Set<string>();
  /** Whether it works in the background, as last told. */
  background = false;
  /** Its shell tasks, by task: the call that started each and the command it
   * runs. Those among `tasks` are its background commands. */
  readonly shells = new Map<string, { call: string; command: string }>();
  /** The calls of the background commands as last told. */
  commandsTold = "";
  /** A compaction done, whose size after is being read. */
  compacted: { turn: string | null; trigger: "auto" | "manual"; before: number } | undefined;
  /** When the latest main-thread API request started (ms), used to compute
   * exact prompt-cache expiry from `cache_creation` TTL buckets. */
  lastRequestAt: number | undefined;
  /** Prompt-cache TTL observed on this session (`5m` or `1h`), in ms. */
  cacheTtlMs: number | undefined;
  /** Whether a request-level message already recorded cache expiry this turn,
   * so turn-level aggregate `result.usage` doesn't overwrite a shorter final request. */
  sawRequestCacheUsage = false;
  /** Exact instant when the session's current prompt cache expires (ms). */
  cacheExpiresAt: number | undefined;
  /** Claude Code's word for the API failure the main thread met in the turn
   * running, or since the last result outside one, which the end that fails
   * it names. A turn begins without one. */
  apiError: SDKAssistantMessageError | undefined;
  /** The limit that API failure's own reading says refused it, with its
   * reset where it gave one (`claudeRefusal`): this failure's alone. */
  refusedBy: { resetsAt?: number } | undefined;
  /** The plan's limits that refuse requests now, by their latest reading,
   * each with when it resets where Claude Code said. */
  refusing = new Map<string, number | undefined>();
  /** The last message of the session's own chain, the agent's or the
   * results it was handed, not a subagent's: where a fork of a turn that
   * just ended cuts (`TurnEnd.checkpoint`), as the SDK's fork wants the
   * kept turn's last entry. */
  tail: string | undefined;
  /** Fast mode, as Matter last set it or the engine last reported it; paused
   * after a rate limit still counts as on. */
  fastOn = false;
  terminalCommands = new Set<string>();
  /** The commands that are skills, by name, as the session's start names them. */
  skillNames = new Set<string>();
  allCommands: SlashCommand[] = [];

  constructor(
    readonly host: StreamHost,
    /** The session's folder, which paths are shown relative to. */
    readonly folder: string,
    /** The mode the session was asked to start in, until the engine says
     * which it is in. */
    public currentMode: string,
  ) {}

  /** What the engine did, told to Matter, unless an end is held for Stop's
   * receipt: then it waits behind it. */
  emit(event: EngineEvent) {
    if (this.receipt?.held.length) this.receipt.held.push({ event });
    else this.host.event(event);
  }

  /** What was held for Stop's receipt, in the order it came. */
  release(held: NonNullable<ClaudeStream["receipt"]>["held"]) {
    for (const each of held)
      if ("event" in each) this.host.event(each.event);
      else this.settle(each.turn, each.end);
  }

  /** The permission mode the engine is in now. */
  get mode(): string {
    return this.currentMode;
  }

  /** Whether the engine runs a turn, or has Matter's prompt to run. */
  get busy(): boolean {
    return this.running !== undefined || this.waiting() !== undefined;
  }

  /** Matter's prompt the engine has yet to take in, with its uuid. */
  waitingEntry(): { uuid: string; sent: Extract<Sent, { kind: "prompt" }> } | undefined {
    for (const [uuid, sent] of this.sent)
      if (sent.kind === "prompt" && this.unechoed.has(uuid)) return { uuid, sent };
    return undefined;
  }

  /** Matter's prompt the engine has yet to take in. */
  waiting(): Extract<Sent, { kind: "prompt" }> | undefined {
    return this.waitingEntry()?.sent;
  }

  /** Where main-thread work belongs now. */
  get owner(): Owner {
    return { turn: this.running ?? null };
  }

  /** Where main-thread work goes: into the turn that runs, or, when none
   * does, Matter's un-echoed prompt (if no background task woke) or a turn
   * the engine began itself, as Claude does answering a background task that
   * finished. */
  work(): Owner {
    if (this.running === undefined) {
      const waiting = this.wakes.size === 0 ? this.waitingEntry() : undefined;
      if (waiting) {
        this.unechoed.delete(waiting.uuid);
        this.begin(waiting.sent.turn);
      } else {
        this.begin(randomUUID());
        this.wakes.clear();
        this.tellBackground();
      }
    }
    return { turn: this.running ?? null };
  }

  /** It works in the background while a task runs, and from one's end until
   * the turn that wakes. */
  tellBackground() {
    const commands = [...this.shells].flatMap(([task, shell]) =>
      this.tasks.has(task) ? [shell] : [],
    );
    const calls = commands.map(({ call }) => call).join("\n");
    if (calls !== this.commandsTold) {
      this.commandsTold = calls;
      this.emit({ kind: "commands", commands });
    }
    const running = this.tasks.size > 0 || this.wakes.size > 0;
    if (running === this.background) return;
    this.background = running;
    this.emit({ kind: "background", running });
  }

  /** A turn starts. Turns never overlap: the engine taking Matter's message
   * in while it ran one of its own has moved on from that one, which ends here. */
  begin(turn: string, message?: string) {
    if (this.running !== undefined) this.finish(this.running, { outcome: "completed" });
    this.running = turn;
    this.apiError = undefined;
    this.refusedBy = undefined;
    this.emit({ kind: "turn-started", turn, ...(message ? { message } : {}) });
  }

  /** Where work said or called goes: main-thread work outside any turn goes
   * into one the engine began (`work`). Only work begins one: the frames
   * around a message, as a stream's start or stop, never do. */
  working(owner: Owner): Owner {
    return owner.turn === null && owner.parent === undefined ? this.work() : owner;
  }

  /** The commands the person may type, without the ones only a terminal shows. */
  get commands(): SlashCommand[] {
    return this.allCommands.filter((command) => !this.terminalCommands.has(command.name));
  }

  set commands(commands: SlashCommand[]) {
    this.allCommands = commands;
  }

  /** Whether the command `name` is one of the session's skills. */
  isSkill(name: string): boolean {
    return this.skillNames.has(name);
  }

  prompted(uuid: string, turn: string): void {
    this.sent.set(uuid, { kind: "prompt", turn });
    this.owned.add(uuid);
    this.unechoed.add(uuid);
  }

  /** A message for the running turn, written next. False when no turn runs,
   * and then it isn't to be written. */
  steered(uuid: string, message: string): boolean {
    const into = this.running;
    if (into === undefined) return false;
    this.sent.set(uuid, { kind: "steer", message, into });
    this.owned.add(uuid);
    this.unechoed.add(uuid);
    return true;
  }

  commanded(uuid: string): void {
    this.sent.set(uuid, { kind: "command" });
    this.owned.add(uuid);
    this.unechoed.add(uuid);
  }

  /** Matter asks to stop the running turn, or the prompt the engine has yet
   * to take in; false when there is neither. Until `interrupted` reads the
   * receipt, a turn that ends waits for it. */
  interrupting(): boolean {
    this.stopping = this.running ?? this.waiting()?.turn;
    if (this.stopping === undefined) return false;
    this.receipt ??= { held: [] };
    return true;
  }

  /** The interrupt's receipt: what it took back from the engine's queue
   * never runs. A steer still waiting runs as a turn of its own once the
   * stopped one ends; without a receipt, every one does. */
  interrupted(cancelled: readonly string[]): void {
    const held = this.receipt?.held ?? [];
    this.receipt = undefined;
    for (const uuid of cancelled) {
      const sent = this.sent.get(uuid);
      if (
        !sent ||
        (sent.kind === "prompt" && !this.unechoed.has(uuid)) ||
        (sent.kind === "steer" && sent.turn !== undefined)
      )
        continue;
      this.sent.delete(uuid);
      this.unechoed.delete(uuid);
      if (sent.kind === "prompt")
        this.host.promptDropped(sent.turn, "ENGINE_REFUSED", "Stopped before it ran");
      else if (sent.kind === "command") this.host.commandEnded(uuid, { outcome: "cancelled" });
      // Taken back before any turn took it: it waits in Matter again.
      else if (sent.taken !== "joined") this.host.steerSettled(sent.message, "not-taken");
    }
    this.release(held);
  }

  get fast(): boolean {
    return this.fastOn;
  }

  /** Matter set Fast mode; the engine's next report says whether it holds. */
  fastSet(on: boolean): void {
    this.fastOn = on;
  }

  /** The engine says whether Fast mode serves: a change shows in the
   * catalogue, and one that turns off what Matter turned on says why. */
  fastReported(state: FastModeState | undefined, reason: FastModeDisabledReason | undefined) {
    if (state === undefined || state === "cooldown") return;
    const on = state === "on";
    if (on === this.fastOn) return;
    const why = reason && FAST_OFF[reason];
    if (this.fastOn && why)
      this.emit({
        kind: "notice",
        severity: "warning",
        text: `Fast mode turned off: ${why}.`,
      });
    this.fastOn = on;
    this.emit({ kind: "catalogue" });
  }

  /** The engine says which permission mode it is in. */
  modeIs(mode: string): void {
    if (mode === this.currentMode) return;
    this.currentMode = mode;
    this.emit({ kind: "mode", mode });
  }

  /** The person declined the permission `call` asked for: it never runs. */
  declined(call: string) {
    const known = this.calls.get(call);
    if (known) known.declined = true;
  }

  /** A permission asked for `call`, which may come before its call streamed:
   * then the request is what makes it known. A subagent asks by its task.
   * Undefined for a subagent that isn't running, which is refused unseen:
   * Claude Code says a subagent started, a model call before it can ask
   * anything, so one the stream doesn't know never started or has ended. */
  asks(call: string, name: string, input: unknown, task: string | undefined): Owner | undefined {
    let owner: Owner;
    if (task === undefined) owner = this.work();
    else {
      const subagent = this.subagents.get(task);
      const started = subagent?.running ? this.calls.get(subagent.call) : undefined;
      if (!subagent || !started) {
        this.host.log(`refused a permission for a subagent that isn't running: ${task}`);
        return undefined;
      }
      owner = { turn: started.turn, parent: subagent.call };
    }
    if (!this.calls.has(call)) this.toolUse(call, name, input, owner, true);
    return owner;
  }

  /** The compaction done, with its size after when it was read: the context
   * as its reading counts it, system prompt and tools included. */
  compactedTo(after: number | undefined): void {
    const done = this.compacted;
    if (!done) return;
    this.compacted = undefined;
    this.emit({
      kind: "compaction",
      state: "done",
      ...done,
      ...(after !== undefined ? { after } : {}),
    });
  }

  /** The engine ended, as `report` says: the turn it ran ends with it, a
   * prompt or a steer it never ran is unknown, and its subagents stopped
   * with it. */
  gone(report: string): void {
    this.compactedTo(undefined);
    const held = this.receipt?.held ?? [];
    this.receipt = undefined;
    this.release(held);
    const end: TurnEnd = { outcome: "failed", ended: true };
    if (this.running !== undefined) this.settle(this.running, end);
    this.running = undefined;
    for (const [uuid, sent] of this.sent) {
      if (sent.kind === "prompt") this.host.promptDropped(sent.turn, "ENGINE_ENDED", report);
      else if (sent.kind === "command") this.host.commandEnded(uuid, end);
      else if (sent.taken !== "joined") this.host.steerSettled(sent.message, "unknown");
    }
    // What ran here ends with the connection, which writes it and tells the agent.
    this.sent.clear();
    this.subagents.clear();
  }

  read(message: SDKMessage) {
    if (
      (message.type === "assistant" ||
        (message.type === "user" && !("isReplay" in message && message.isReplay))) &&
      message.parent_tool_use_id === null &&
      message.uuid
    )
      this.tail = message.uuid;
    switch (message.type) {
      case "stream_event":
        return this.streamed(message);
      case "assistant":
        return this.assistant(message);
      case "user":
        if (
          ("isReplay" in message && message.isReplay) ||
          (message.parent_tool_use_id === null &&
            message.uuid !== undefined &&
            this.unechoed.has(message.uuid))
        )
          return this.echo(message);
        return this.results(message);
      case "result":
        return this.result(message);
      case "rate_limit_event": {
        const limit = claudeLimit(message.rate_limit_info);
        if (limit?.refuses) this.refusing.set(limit.type, limit.resetsAt);
        else if (limit) this.refusing.delete(limit.type);
        const reading = claudeQuota(message.rate_limit_info);
        if (!reading) return;
        for (const window of reading.windows) this.windows.set(window.id, window);
        return this.emit({
          kind: "quota",
          reading: { ...reading, windows: [...this.windows.values()] },
        });
      }
      case "system":
        return this.system(message);
      default:
        return;
    }
  }

  system = readSystem;

  /** Where the work of a thread belongs: the main thread's, or a subagent's
   * by its call. A thread whose call isn't known is the engine's mistake. */
  ownerOf(parent: string | null): Owner | undefined {
    if (parent === null) return this.owner;
    const call = this.calls.get(parent);
    if (call) return { turn: call.turn, parent };
    this.host.log(`dropped the work of an unknown subagent call ${parent}`);
    return undefined;
  }

  streamed(message: SDKPartialAssistantMessage) {
    if (message.parent_tool_use_id === null) this.acknowledge(takenUuids(message));
    const owner = this.ownerOf(message.parent_tool_use_id);
    if (!owner) return;
    const thread = message.parent_tool_use_id ?? MAIN;
    const event = message.event;
    if (event.type === "message_start") {
      this.streaming.set(thread, event.message.id);
      if (message.parent_tool_use_id === null) {
        this.lastRequestAt = Date.now();
        this.noteCacheUsage(event.message.usage, true);
      }
      return;
    }
    const id = this.streaming.get(thread);
    if (id === undefined) return;
    const blocks = this.blocksOf(id);
    if (event.type === "content_block_start") {
      const block = event.content_block;
      if (block.type === "text" || block.type === "thinking")
        blocks.push({
          type: block.type,
          key: `${id}:${this.nextBlock++}`,
          text: "",
          index: event.index,
          done: false,
        });
      else if (block.type === "tool_use" && !this.calls.has(block.id))
        this.toolUse(block.id, block.name, block.input, owner, false);
      return;
    }
    if (event.type !== "content_block_delta") return;
    const block = blocks.find((entry) => entry.index === event.index);
    if (!block) return;
    const delta =
      event.delta.type === "text_delta"
        ? event.delta.text
        : event.delta.type === "thinking_delta"
          ? event.delta.thinking
          : undefined;
    if (!delta) return;
    block.text += delta;
    this.said(block, delta, owner);
  }

  assistant(message: SDKAssistantMessage) {
    if (message.parent_tool_use_id === null) this.acknowledge(takenUuids(message));
    const owner = this.ownerOf(message.parent_tool_use_id);
    if (!owner) return;
    // An API failure written as a message: the turn's result says it failed,
    // and with what status, which decides what it was (`failure`).
    if (message.error) {
      if (message.parent_tool_use_id === null) {
        this.apiError = message.error;
        this.refusedBy = message.error === "rate_limit" ? claudeRefusal(message) : undefined;
      }
      return;
    }
    if (message.parent_tool_use_id === null) this.noteCacheUsage(message.message.usage, true);
    this.subagentModel(message);
    const id = message.message.id;
    for (const block of message.message.content) {
      if (block.type === "text") this.completed(id, "text", block.text, owner);
      else if (block.type === "thinking") this.completed(id, "thinking", block.thinking, owner);
      else if (block.type === "tool_use")
        this.toolUse(block.id, block.name, block.input, owner, true);
    }
  }

  /** A running subagent's model, from its first reply a model wrote: the
   * API's word for what answered, named by Claude Code's list, or its id when
   * the list has none; and the effort its call asked for, only when that
   * model is known to run at it. */
  subagentModel(message: SDKAssistantMessage) {
    const call = message.parent_tool_use_id;
    const { model } = message.message;
    if (call === null || model === SYNTHETIC_MODEL) return;
    const task = this.calls.get(call)?.task;
    const subagent = task === undefined ? undefined : this.subagents.get(task);
    if (!subagent?.running || subagent.modelled) return;
    subagent.modelled = true;
    const known = this.host.modelOf?.(model);
    const effort =
      subagent.asked && known?.efforts.includes(subagent.asked) ? subagent.asked : undefined;
    this.emit({
      kind: "subagent",
      call,
      state: "running",
      runs: {
        engine: "claude",
        model: known?.name ?? model,
        ...(effort ? { effort: effortName(effort) } : {}),
      },
    });
  }

  /** A completed block: what its deltas didn't say, so streamed text is never
   * said twice; all of it when it never streamed (a subagent's). */
  completed(id: string, type: Block["type"], text: string, owner: Owner) {
    const blocks = this.blocksOf(id);
    const streamed = blocks.find(
      (block) => block.type === type && !block.done && block.index !== undefined,
    );
    if (streamed) {
      streamed.done = true;
      if (!text.startsWith(streamed.text)) {
        this.host.log(`a completed ${type} block differs from what streamed of it`);
        return;
      }
      const rest = text.slice(streamed.text.length);
      if (rest) this.said(streamed, rest, owner);
      return;
    }
    if (!text) return;
    const block: Block = { type, key: `${id}:${this.nextBlock++}`, text, done: true };
    blocks.push(block);
    this.said(block, text, owner);
  }

  said(block: Block, delta: string, owner: Owner) {
    this.emit({
      kind: block.type === "text" ? "text" : "thought",
      ...this.working(owner),
      message: block.key,
      delta,
    });
  }

  blocksOf(id: string): Block[] {
    const blocks = this.blocks.get(id) ?? [];
    this.blocks.set(id, blocks);
    return blocks;
  }

  /** A call as it streams in (`complete` false: only its name is known yet)
   * or once its input is whole. */
  toolUse(id: string, name: string, input: unknown, owner: Owner, complete: boolean) {
    let call = this.calls.get(id);
    const fresh = !call;
    if (!call) {
      call = { ...this.working(owner), name, input };
      this.calls.set(id, call);
      this.lookUpApp(id, call);
    } else if (complete) call.input = input;
    if (!shownAsCall(name)) {
      if (complete && name === "TodoWrite")
        this.plan(this.taskList.apply(name, input, undefined), call);
      return;
    }
    const report = callReport(name, input, this.folder);
    const app = call.app ? { app: call.app } : {};
    this.reportCall(
      id,
      call,
      complete
        ? { ...report, ...app, status: "pending" }
        : {
            title: report.title,
            toolKind: report.toolKind,
            ...(report.mcp ? { mcp: report.mcp } : {}),
            ...app,
            status: "pending",
          },
    );
    // What main shows under the call may have come before the call it names.
    const shown = fresh ? this.join.call(id, "") : undefined;
    if (shown) this.emit(shownUnder(id, shown));
  }

  /** The task of the subagent the call `id` started, once Claude reported it. */
  taskOfCall(id: string): string | undefined {
    return this.calls.get(id)?.task;
  }

  /** The task of the background command the call `id` started, while it runs. */
  shellOfCall(id: string): string | undefined {
    for (const [task, shell] of this.shells)
      if (shell.call === id && this.tasks.has(task)) return task;
    return undefined;
  }

  /** The turn of the call `id` (`null` outside any), once the stream has reported it. */
  turnOfCall(id: string): { turn: string | null } | undefined {
    const call = this.calls.get(id);
    return call ? { turn: call.turn } : undefined;
  }

  /** What main shows under a call Claude named on its request: on that call
   * now, or once the engine reports it. Another engine's call is never one
   * of this session's. */
  underCall(shown: UnderCall): void {
    if (shown.call && shown.call.engine !== "claude") return;
    const named = shown.call && { call: shown.call.call, where: "" };
    const call = this.join.join(shown, named);
    if (call !== undefined) this.emit(shownUnder(call, shown));
  }

  /** An MCP call's app, which its report carries from when it is known: a
   * call before its server's tools were read has it reported then, with its
   * result if that came first. */
  lookUpApp(id: string, call: Call) {
    if (!isMcpTool(call.name)) return;
    const app = this.host.appOf?.(call.name, (found) => {
      call.app = found;
      this.reportCall(id, call, { app: found, ...(call.result ? { result: call.result } : {}) });
    });
    if (app) call.app = app;
  }

  reportCall(id: string, call: Call, report: ToolReport) {
    this.emit({
      kind: "tool",
      turn: call.turn,
      ...(call.parent ? { parent: call.parent } : {}),
      call: id,
      report,
    });
  }

  plan(steps: Extract<EngineEvent, { kind: "plan" }>["steps"] | undefined, call: Call) {
    if (!steps) return;
    this.emit({
      kind: "plan",
      turn: call.turn,
      ...(call.parent ? { parent: call.parent } : {}),
      steps,
    });
  }

  /** Tool results, in the user message the engine adds for them. */
  results(message: SDKUserMessage) {
    const content = message.message.content;
    if (typeof content === "string") return;
    const results = content.flatMap((block) => (block.type === "tool_result" ? [block] : []));
    for (const block of results) {
      const call = this.calls.get(block.tool_use_id);
      if (!call) {
        this.host.log(`dropped the result of an unknown call ${block.tool_use_id}`);
        continue;
      }
      if (call.task === undefined) this.calls.delete(block.tool_use_id);
      // The structured output belongs to the one result its message carries.
      const structured = results.length === 1 ? message.tool_use_result : undefined;
      if (isMcpTool(call.name)) call.result = mcpResult(block as ToolResult);
      if (shownAsCall(call.name)) {
        const report = resultReport(call.name, block as ToolResult, structured);
        this.reportCall(block.tool_use_id, call, {
          ...report,
          ...(call.declined && report.status === "failed" ? { status: "declined" as const } : {}),
          // An app reads the result whole; Claude reports no structured content of it.
          ...(call.app && call.result ? { result: call.result } : {}),
        });
      } else this.plan(this.taskList.apply(call.name, call.input, structured), call);
    }
  }

  /** Matter's messages the engine has now taken in, whether reported by a
   * replay echo or by `user_message_uuids` on a turn's init, status, stream,
   * assistant or result frame (synthetic messages omit the replay echo). */
  acknowledge(uuids: readonly string[]) {
    for (const uuid of uuids) {
      if (!this.unechoed.delete(uuid)) continue;
      const sent = this.sent.get(uuid);
      if (!sent || sent.kind === "command") continue;
      if (sent.kind === "prompt") {
        this.begin(sent.turn);
        continue;
      }
      // Taken into the turn it was sent into, while that one runs; else the
      // engine runs it as a turn of its own.
      if (!sent.taken) {
        sent.taken = "joined";
        this.host.steerSettled(sent.message, "joined");
      } else if (sent.taken !== "joined" && sent.turn === undefined) {
        sent.turn = randomUUID();
        this.begin(sent.turn, sent.message);
        this.host.steerSettled(sent.message, "later");
      }
    }
  }

  /** The engine took a message in: Matter's starts or joins a turn; anyone
   * else's words were typed in another client of the session. */
  echo(message: SDKUserMessage) {
    if (message.parent_tool_use_id !== null) return;
    if (message.uuid !== undefined && this.owned.has(message.uuid)) {
      this.acknowledge([message.uuid]);
      return;
    }
    // Typed in another client, it starts the turn the engine runs for it,
    // when none runs, without stealing a prompt of Matter's still waiting.
    if (message.origin?.kind === "human" && !message.isSynthetic) {
      if (this.running === undefined) {
        this.begin(randomUUID());
        this.wakes.clear();
        this.tellBackground();
      }
      this.remote(message);
    }
  }

  remote(message: SDKUserMessage) {
    const content = message.message.content;
    const text =
      typeof content === "string"
        ? content
        : content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
    if (text && message.uuid)
      this.emit({ kind: "remote-message", message: message.uuid, delta: text });
  }

  /** Records exact prompt-cache expiry from Anthropic's `cache_creation` TTL breakdown. */
  noteCacheUsage(
    usage:
      | {
          cache_creation?: {
            ephemeral_1h_input_tokens?: number | null;
            ephemeral_5m_input_tokens?: number | null;
          } | null;
          cache_read_input_tokens?: number | null;
        }
      | null
      | undefined,
    fromRequest = false,
  ) {
    if (!usage) return;
    const oneHour = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    const fiveMin = usage.cache_creation?.ephemeral_5m_input_tokens ?? 0;
    const base = this.lastRequestAt ?? Date.now();
    if (oneHour > 0) {
      this.cacheTtlMs = CACHE_1H_MS;
      this.cacheExpiresAt = base + CACHE_1H_MS;
      if (fromRequest) this.sawRequestCacheUsage = true;
    } else if (fiveMin > 0) {
      this.cacheTtlMs = CACHE_5M_MS;
      this.cacheExpiresAt = base + CACHE_5M_MS;
      if (fromRequest) this.sawRequestCacheUsage = true;
    } else if ((usage.cache_read_input_tokens ?? 0) > 0 && this.cacheTtlMs !== undefined) {
      this.cacheExpiresAt = base + this.cacheTtlMs;
      if (fromRequest) this.sawRequestCacheUsage = true;
    }
  }

  /** A result ends the turn the engine runs, and Matter's messages it lists
   * as taken in are done with. */
  result(result: SDKResultMessage) {
    this.fastReported(result.fast_mode_state, result.fast_mode_disabled_reason);
    if (!this.sawRequestCacheUsage) this.noteCacheUsage(result.usage);
    this.sawRequestCacheUsage = false;
    const cause = this.failure(result);
    this.apiError = undefined;
    this.refusedBy = undefined;
    const taken = takenUuids(result);
    this.acknowledge(taken);
    for (const uuid of taken) {
      const sent = this.sent.get(uuid);
      if (sent?.kind === "command") {
        this.sent.delete(uuid);
        this.host.commandEnded(uuid, turnEnd(result, false, cause));
      }
    }
    const turn = this.running;
    if (turn !== undefined) {
      const end = turnEnd(result, this.stopping === turn, cause);
      this.finish(
        turn,
        end.outcome === "completed" && this.tail ? { ...end, checkpoint: this.tail } : end,
      );
    }
    this.prune();
  }

  /** Why the turn running failed, by Claude Code's word for its API failure
   * and, where its result came, that result's HTTP status: a usage limit goes
   * with when the limits refusing it reset. Claude Code calls a 403
   * `authentication_failed` too: that account is signed in and may not do
   * this. Any other is a sign-out, which this says as it decides it. */
  failure(result?: SDKResultMessage): TurnFailure | undefined {
    const status = result?.subtype === "success" ? result.api_error_status : undefined;
    // Claude can refuse subscription access while the account remains
    // signed in. Its error code does not establish a missed payment.
    if (this.apiError === "oauth_org_not_allowed")
      return {
        denied: true,
        said: "Claude Code can't use this subscription. Check your account on claude.ai, then try again.",
      };
    if (this.apiError === "authentication_failed") {
      if (status === FORBIDDEN) return { denied: true };
      this.emit({ kind: "identity", signedIn: false });
    }
    // A result with no API failure written before it says it by its status.
    const error = this.apiError ?? (status == null ? undefined : STATUS_ERRORS[status]);
    const refused = this.refusedBy;
    const cause = causeOf(error, this.refusing.size > 0 || refused !== undefined);
    if (cause === undefined) return MODEL_FAILURES.includes(error) ? { model: true } : undefined;
    if (cause !== "usageLimit") return { cause };
    const resetsAt = resetOfAll([
      ...this.refusing.values(),
      ...(refused === undefined ? [] : [refused.resetsAt]),
    ]);
    return { cause, ...(resetsAt === undefined ? {} : { resetsAt }) };
  }

  /** Ends `turn`, once Stop's receipt is read when one is due. A steer it
   * never took runs as a turn of its own after it. */
  finish(turn: string, end: TurnEnd) {
    if (this.running === turn) this.running = undefined;
    for (const sent of this.sent.values())
      if (sent.kind === "steer" && !sent.taken && sent.into === turn) sent.taken = "later";
    if (this.receipt) this.receipt.held.push({ turn, end });
    else this.settle(turn, end);
  }

  /** The turn ends: what Matter sent for it is done with. */
  settle(turn: string, end: TurnEnd) {
    for (const [uuid, sent] of this.sent) {
      if (sent.kind === "command") continue;
      if (sent.kind === "prompt") {
        if (sent.turn === turn) this.sent.delete(uuid);
      } else if ((sent.taken === "joined" ? sent.into : sent.turn) === turn) this.sent.delete(uuid);
    }
    if (this.stopping === turn) this.stopping = undefined;
    this.emit({ kind: "turn-ended", turn, end });
  }

  /** Forgets the blocks of messages that have arrived whole. */
  prune() {
    for (const [id, blocks] of this.blocks)
      if (blocks.every((block) => block.done)) this.blocks.delete(id);
  }
}
