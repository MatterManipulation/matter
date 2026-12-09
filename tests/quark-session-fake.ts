import * as Effect from "effect/Effect";
import type { EngineId } from "../src/agent/engines.ts";
import type { AppBinding, UnderCall } from "../src/agent/protocol.ts";
import type { QuarkSession, SessionHooks } from "../src/agent/quark-sessions.ts";
import type { SessionView } from "../src/agent/view.ts";
import type { ScheduledMessage } from "../src/home/schedules.ts";
import type { Entry, MessageDraft, PageDraft } from "../src/home/transcript.ts";
import type { AgentStamp } from "../src/sdk/agent-stamp.ts";
import type { CutOffKind } from "../src/sdk/cut-off.ts";

/** A session that writes what it's sent at once, as a journal that never fails would. */
/** A person's message as the fake session took it. */
type SentMessage = {
  id?: string;
  text: string;
  attachments?: unknown[];
  context?: unknown[];
  gluons?: unknown[];
};

export class FakeSession implements QuarkSession {
  get view() {
    return Effect.sync(() => this.current);
  }
  current: SessionView = {
    engine: "claude",
    auth: { state: "unknown" },
    connection: { state: "stopped" },
    options: [],
    running: false,
    queued: [],
    approvals: [],
    questions: [],
    commands: [],
  };
  sent: SentMessage[] = [];
  opened = 0;
  restarted: string[] = [];
  rested = 0;
  stopped = 0;
  /** The journal refuses writes, as a full disk does: nothing is kept. */
  failing = false;
  note() {
    return Effect.void;
  }
  answeredQuestions: unknown[][] = [];
  answerQuestion(id: string, answers: unknown, by: AgentStamp | EngineId) {
    return Effect.sync(() => {
      this.answeredQuestions.push([id, answers, by]);
      return undefined;
    });
  }
  fromMatterSent: Extract<MessageDraft, { kind: "matter" }>[] = [];
  continueCutOff() {
    return Effect.sync(() => {});
  }
  stoppedSubagents: string[] = [];
  helperBound() {
    return Effect.succeed(undefined);
  }
  helperRow() {
    return Effect.succeed(false);
  }
  helperAsks() {
    return Effect.void;
  }
  helperWait() {
    return Effect.void;
  }
  subagent() {
    return Effect.succeed({ text: "No helpers in this test", failed: true });
  }
  stopSubagent(call: string) {
    return Effect.sync(() => {
      this.stoppedSubagents.push(call);
    }).pipe(Effect.as(undefined));
  }
  stopCommand(_call: string) {
    return Effect.void;
  }
  underCalls: UnderCall[] = [];
  closed: string | undefined;
  /** Whether its close cut a running turn off, to carry on at the next start. */
  closedCutOff: CutOffKind | undefined;
  refuse: string | undefined;
  private written: Entry[] = [];
  constructor(
    readonly hooks: SessionHooks,
    waiting = false,
    engine: "claude" | "codex" = "claude",
  ) {
    this.current.engine = engine;
    // A journal that kept a message in its queue, as one a restart cut off does.
    if (waiting)
      this.current.queued = [
        {
          kind: "user",
          id: "q1",
          at: 0,
          text: "Waiting",
          delivery: { state: "queued", position: [1] },
        },
      ];
  }
  transcript() {
    return Effect.sync(() => {
      return [...this.written];
    });
  }
  load() {
    return Effect.sync(() => {});
  }
  open() {
    return Effect.sync(() => {
      this.opened += 1;
    });
  }
  retried = 0;
  retryWrites() {
    return Effect.sync(() => {
      this.retried += 1;
    });
  }
  underCall(shown: UnderCall) {
    return Effect.sync(() => {
      this.underCalls.push(shown);
    });
  }
  turnNow() {
    return Effect.succeed(null);
  }
  appAsked: unknown[][] = [];
  appDocument(call: string) {
    return Effect.sync(() => {
      this.appAsked.push(["document", call]);
      return {
        app: {
          engine: "claude" as const,
          session: "s1",
          server: "weather",
          identity: { digest: "a".repeat(64), declared: "your settings", reached: "node" },
          call,
        },
        resource: { uri: "ui://weather/forecast", text: "<p>app</p>" },
      };
    });
  }
  appCall(_document: string, app: AppBinding, name: string, args: Record<string, unknown>) {
    return Effect.sync(() => {
      this.appAsked.push(["call", app, name, args]);
      return { result: { content: [] } };
    });
  }
  appClosed(document: string) {
    return Effect.sync(() => {
      this.appAsked.push(["close", document]);
    });
  }
  signedIn() {
    return Effect.sync(() => {
      this.restarted.push("Signed in");
    });
  }
  reconnect() {
    return Effect.sync(() => {
      this.restarted.push("Reconnected");
    });
  }
  rest() {
    return Effect.sync(() => {
      this.rested += 1;
    });
  }
  send(message: SentMessage) {
    return Effect.sync(() => {
      this.sent.push(message);
      const id = message.id ?? "none";
      if (this.failing) {
        this.current = { ...this.current, transcriptProblem: { message: "No space left" } };
        return;
      }
      if (this.refuse)
        return this.hooks.kept(id, { code: "TRANSCRIPT_RECORD_INVALID", message: this.refuse });
      this.written.push({ kind: "note", id, at: 0, text: message.text, tone: "info" });
      this.hooks.entries(this.written.slice(-1));
      this.hooks.kept(id);
    }).pipe(Effect.as(undefined));
  }
  /** For each of Matter's messages, the turn it goes only while it is the last after. */
  fromMatterAfter: (string | undefined)[] = [];
  carried(_message: Extract<MessageDraft, { kind: "matter" }>) {
    return Effect.void;
  }
  uncarried(_id: string) {
    return Effect.void;
  }
  fromMatter(message: Extract<MessageDraft, { kind: "matter" }>, last?: string) {
    return Effect.sync(() => {
      this.fromMatterSent.push(message);
      this.fromMatterAfter.push(last);
      this.hooks.reported(message.id);
    });
  }
  scheduledSent: ScheduledMessage[] = [];
  scheduled(message: ScheduledMessage) {
    return Effect.sync(() => {
      this.scheduledSent.push(message);
    });
  }
  stop() {
    return Effect.sync(() => {
      this.stopped += 1;
    });
  }
  sendNow() {
    return Effect.sync(() => {});
  }
  forksChanged() {
    return Effect.sync(() => {});
  }
  /** When the limit that ended `turn` resets, as Claude read it. */
  lastIs(_turn: string) {
    return Effect.succeed(undefined);
  }
  limitOf(turn: string) {
    return Effect.succeed({ at: 1000, turn, engine: "claude" as const });
  }
  letGo(_turn: string) {
    return Effect.void;
  }
  /** The choices it was given, in order. */
  chosen: [string, string][] = [];
  setOption(id: string, value: string) {
    return Effect.sync(() => {
      this.chosen.push([id, value]);
      this.current = {
        ...this.current,
        options: this.current.options.map((option) =>
          option.id === id
            ? { ...option, choice: { state: "pending", when: "connection", value } }
            : option,
        ),
      };
    });
  }
  /** The person's acts it took, by op, a mode with the one chosen. */
  acts: string[] = [];
  setMode(mode: string) {
    return Effect.sync(() => {
      this.acts.push(`set-mode ${mode}`);
    });
  }
  plan() {
    return Effect.sync(() => {
      this.acts.push("plan");
    });
  }
  followAccess() {
    return Effect.sync(() => {});
  }
  implement() {
    return Effect.sync(() => {
      this.acts.push("implement");
    });
  }
  compact() {
    return Effect.sync(() => {
      this.acts.push("compact");
    });
  }
  takeBack() {
    return Effect.sync(() => {
      this.acts.push("take-back");
      return { text: "" };
    });
  }
  copyBack() {
    return Effect.sync(() => {
      this.acts.push("copy-back");
      return { text: "" };
    });
  }
  release() {
    return Effect.sync(() => {});
  }
  /** The pages it was given to write. */
  pages: PageDraft[] = [];
  page(draft: PageDraft) {
    return Effect.sync(() => {
      this.pages.push(draft);
    }).pipe(Effect.as(undefined));
  }
  answer() {
    return Effect.sync(() => {
      this.acts.push("answer");
    });
  }
  reply() {
    return Effect.sync(() => {
      this.acts.push("reply");
    });
  }
  continueTurn(turn: string) {
    return Effect.sync(() => {
      this.acts.push(`continue-cut-off ${turn}`);
    });
  }
  close(reason: string, cutOff?: CutOffKind) {
    return Effect.sync(() => {
      this.closed = reason;
      this.closedCutOff = cutOff;
    });
  }
  left = false;
  leave() {
    return Effect.sync(() => {
      this.left = true;
    });
  }
}
