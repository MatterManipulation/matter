// The OpenCode driver's pure parts: the correlation table's steps, the
// requests it makes of Matter, its modes' rules and the server's output.
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { describe, expect, test } from "vitest";
import { cutAt } from "../src/agent/drivers/opencode.ts";
import {
  type Action,
  compacting,
  sent,
  steering,
  step,
  type Table,
  tableOf,
} from "../src/agent/drivers/opencode-events.ts";
import { MODES, planRules, postureOf, type Rule } from "../src/agent/drivers/opencode-modes.ts";
import {
  afterRefusedAnswer,
  formReply,
  mcpOf,
  questionOf,
  replyOf,
} from "../src/agent/drivers/opencode-requests.ts";
import { listened, sseFrames } from "../src/agent/drivers/opencode-server.ts";
import { Event } from "../src/agent/drivers/opencode-wire.ts";
import { turnFailure } from "../src/agent/engine-failures.ts";

const ROOT = "ses_root";
const CHILD = "ses_child";
const fresh = () =>
  tableOf(ROOT, 0, new Map([["opencode/m", 1000]]), ["matter", "files", "files_extra"], "/work");

/** Each event in turn: the events Matter hears and the driver's actions. */
function run(table: Table, events: readonly Event[]) {
  const heard: unknown[] = [];
  const actions: Action[] = [];
  let now = table;
  for (const event of events) {
    const next = step(now, event);
    heard.push(...next.events);
    actions.push(...next.actions);
    now = next.table;
  }
  return { table: now, heard, actions };
}

const at = (sessionID: string) => ({ sessionID });
const tokens = { input: 10, output: 5, reasoning: 1, cache: { read: 3, write: 0 } };

describe("turns", () => {
  test("OpenCode trying again is the turn's state", () => {
    const { heard } = run(fresh(), [
      {
        type: "session.retry.scheduled",
        data: { ...at(ROOT), error: { type: "APIError", message: "overloaded" } },
      },
      { type: "session.retry.scheduled", data: at(ROOT) },
    ]);
    // It doesn't say whether it reached its service: what it hit is a problem.
    expect(heard).toEqual([
      { kind: "retrying", unreachable: false },
      { kind: "retrying", unreachable: false },
    ]);
  });

  test("Matter's prompt starts its turn only when OpenCode delivers it", () => {
    const { heard, actions } = run(sent(fresh(), "msg_a", "t1"), [
      { type: "session.execution.started", data: at(ROOT) },
    ]);
    expect(heard).toEqual([]);
    expect(actions).toEqual([]);
    const delivered = run(sent(fresh(), "msg_a", "t1"), [
      { type: "session.execution.started", data: at(ROOT) },
      { type: "session.inbox.delivered", data: { ...at(ROOT), inboxID: "msg_a" } },
    ]);
    expect(delivered.heard).toEqual([{ kind: "turn-started", turn: "t1" }]);
    expect(delivered.actions).toEqual([{ kind: "started", inbox: "msg_a" }]);
  });

  test("an execution that does anything else first is OpenCode's own turn, and its failure names its cause", () => {
    const { heard, table } = run(fresh(), [
      { type: "session.execution.started", data: at(ROOT) },
      {
        type: "session.step.started",
        data: { ...at(ROOT), model: { providerID: "opencode", id: "m" } },
      },
      { type: "session.step.ended", data: { ...at(ROOT), tokens } },
      {
        type: "session.execution.failed",
        data: { ...at(ROOT), error: { type: "provider.auth", message: "Invalid API key" } },
      },
    ]);
    expect(heard).toEqual([
      { kind: "turn-started", turn: "opencode:ses_root:1" },
      { kind: "usage", used: 18, size: 1000 },
      {
        kind: "turn-ended",
        turn: "opencode:ses_root:1",
        end: {
          outcome: "failed",
          cause: "signedOut",
          said: "Invalid API key",
          report: "provider.auth: Invalid API key",
        },
      },
    ]);
    expect(table.ended).toBe(1);
  });

  test("a provider's quota with HTTP 402 is an account with no credit, never a limit that resets; other quota stays a usage limit", () => {
    /** OpenCode's failure of its turn, as its server sends it, decoded as Matter reads it. */
    const failed = (error: object) =>
      run(fresh(), [
        { type: "session.execution.started", data: at(ROOT) },
        Schema.decodeUnknownSync(Event)({
          type: "session.execution.failed",
          data: { ...at(ROOT), error },
        }),
      ]).heard.flatMap((event) =>
        (event as { kind: string }).kind === "turn-ended" ? [(event as { end: unknown }).end] : [],
      );
    const [credit] = failed({
      type: "provider.quota",
      status: 402,
      message: "Insufficient credit balance.",
    });
    expect(credit).toEqual({
      outcome: "failed",
      noCredit: true,
      report: "provider.quota: Insufficient credit balance.",
    });
    const line = turnFailure("opencode", { noCredit: true });
    expect(line).not.toContain("limit");
    expect(failed({ type: "provider.quota", status: 429, message: "Quota exceeded." })).toEqual([
      { outcome: "failed", cause: "usageLimit", report: "provider.quota: Quota exceeded." },
    ]);
  });

  test("a prompt OpenCode takes into an execution of its own, as its plan agent's reminder starts one, ends OpenCode's turn and runs the rest as the prompt's", () => {
    const { heard, actions } = run(sent(fresh(), "msg_a", "t1"), [
      { type: "session.execution.started", data: at(ROOT) },
      {
        type: "session.step.started",
        data: { ...at(ROOT), model: { providerID: "opencode", id: "m" } },
      },
      { type: "session.inbox.delivered", data: { ...at(ROOT), inboxID: "msg_a" } },
      { type: "session.execution.succeeded", data: at(ROOT) },
    ]);
    expect(heard).toEqual([
      { kind: "turn-started", turn: "opencode:ses_root:1" },
      { kind: "turn-ended", turn: "opencode:ses_root:1", end: { outcome: "completed" } },
      { kind: "turn-started", turn: "t1" },
      { kind: "turn-ended", turn: "t1", end: { outcome: "completed", checkpoint: "1" } },
    ]);
    expect(actions).toContainEqual({ kind: "started", inbox: "msg_a" });
  });

  test("OpenCode's own input delivered with the prompt starts no turn of its own", () => {
    // Its plan agent's reminder, delivered with Matter's prompt before any step.
    const { heard, actions } = run(sent(fresh(), "msg_a", "t1"), [
      { type: "session.execution.started", data: at(ROOT) },
      { type: "session.inbox.delivered", data: { ...at(ROOT), inboxID: "msg_reminder" } },
      { type: "session.inbox.delivered", data: { ...at(ROOT), inboxID: "msg_a" } },
      { type: "session.execution.succeeded", data: at(ROOT) },
    ]);
    expect(heard).toEqual([
      { kind: "turn-started", turn: "t1" },
      { kind: "turn-ended", turn: "t1", end: { outcome: "completed", checkpoint: "1" } },
    ]);
    expect(actions).toContainEqual({ kind: "started", inbox: "msg_a" });
  });

  test("a prompt OpenCode cancels before a turn took it is dropped", () => {
    const { actions, table } = run(sent(fresh(), "msg_a", "t1"), [
      { type: "session.inbox.cancelled", data: { ...at(ROOT), inboxID: "msg_a" } },
    ]);
    expect(actions).toEqual([{ kind: "dropped", inbox: "msg_a" }]);
    expect(table.prompts.size).toBe(0);
  });

  test("a turn's checkpoint counts the executions the session's history held before it", () => {
    const resumed = tableOf(ROOT, 4, new Map(), [], "/work");
    const { heard } = run(sent(resumed, "msg_a", "t1"), [
      { type: "session.execution.started", data: at(ROOT) },
      { type: "session.inbox.delivered", data: { ...at(ROOT), inboxID: "msg_a" } },
      { type: "session.execution.succeeded", data: at(ROOT) },
    ]);
    expect(heard.at(-1)).toEqual({
      kind: "turn-ended",
      turn: "t1",
      end: { outcome: "completed", checkpoint: "5" },
    });
  });
});

describe("steers and compaction", () => {
  const running = () =>
    run(sent(fresh(), "msg_a", "t1"), [
      { type: "session.execution.started", data: at(ROOT) },
      { type: "session.inbox.delivered", data: { ...at(ROOT), inboxID: "msg_a" } },
    ]).table;

  test("a steer OpenCode delivers while the execution runs joined the running turn", () => {
    const { heard, actions, table } = run(steering(running(), "msg_s", "m1"), [
      { type: "session.inbox.delivered", data: { ...at(ROOT), inboxID: "msg_s" } },
      { type: "session.execution.succeeded", data: at(ROOT) },
    ]);
    expect(actions).toContainEqual({
      kind: "steered",
      inbox: "msg_s",
      outcome: { kind: "joined" },
    });
    expect(heard.filter((event) => (event as { kind: string }).kind.startsWith("turn-"))).toEqual([
      { kind: "turn-ended", turn: "t1", end: { outcome: "completed", checkpoint: "1" } },
    ]);
    expect(table.steers.size).toBe(0);
  });

  test("a steer an execution starts with is a turn of its own, which names its message", () => {
    const { heard, actions } = run(steering(running(), "msg_s", "m1"), [
      { type: "session.execution.succeeded", data: at(ROOT) },
      { type: "session.execution.started", data: at(ROOT) },
      { type: "session.inbox.delivered", data: { ...at(ROOT), inboxID: "msg_s" } },
    ]);
    expect(heard.at(-1)).toEqual({
      kind: "turn-started",
      turn: `opencode:${ROOT}:2`,
      message: "m1",
    });
    expect(actions.at(-1)).toEqual({
      kind: "steered",
      inbox: "msg_s",
      outcome: { kind: "later" },
    });
  });

  test("a steer OpenCode cancels was never taken", () => {
    const { actions, table } = run(steering(running(), "msg_s", "m1"), [
      { type: "session.inbox.cancelled", data: { ...at(ROOT), inboxID: "msg_s" } },
    ]);
    expect(actions).toEqual([{ kind: "steered", inbox: "msg_s", outcome: { kind: "not-taken" } }]);
    expect(table.steers.size).toBe(0);
  });

  test("Matter's compaction runs in no turn, ends when it says so, and counts as an execution", () => {
    const { heard, actions, table } = run(compacting(fresh(), "msg_c"), [
      { type: "session.execution.started", data: at(ROOT) },
      { type: "session.inbox.delivered", data: { ...at(ROOT), inboxID: "msg_c" } },
      { type: "session.compaction.started", data: { ...at(ROOT), reason: "manual" } },
      { type: "session.compaction.ended", data: { ...at(ROOT), reason: "manual" } },
      { type: "session.execution.succeeded", data: at(ROOT) },
    ]);
    expect(heard).toEqual([
      { kind: "compaction", turn: null, state: "running", trigger: "manual" },
      { kind: "compaction", turn: null, state: "done", trigger: "manual" },
    ]);
    expect(actions).toEqual([{ kind: "compacted" }]);
    expect(table.ended).toBe(1);
    expect(table.turn).toEqual({ kind: "idle" });
  });

  test("Matter's compaction fails with OpenCode's words, or with its execution's end", () => {
    const begun: Event[] = [
      { type: "session.execution.started", data: at(ROOT) },
      { type: "session.inbox.delivered", data: { ...at(ROOT), inboxID: "msg_c" } },
    ];
    const failed = run(compacting(fresh(), "msg_c"), [
      ...begun,
      {
        type: "session.compaction.failed",
        data: { ...at(ROOT), reason: "manual", error: { type: "api", message: "too long" } },
      },
      { type: "session.execution.succeeded", data: at(ROOT) },
    ]);
    expect(failed.actions).toEqual([{ kind: "compacted", failed: "too long" }]);
    const cut = run(compacting(fresh(), "msg_c"), [
      ...begun,
      { type: "session.compaction.started", data: { ...at(ROOT), reason: "manual" } },
      { type: "session.execution.interrupted", data: { ...at(ROOT), reason: "user" } },
    ]);
    expect(cut.actions).toEqual([{ kind: "compacted", failed: "it was interrupted (user)" }]);
    // Its line, running until then, ends failed.
    expect(cut.heard.at(-1)).toEqual({
      kind: "compaction",
      turn: null,
      state: "failed",
      trigger: "manual",
    });
    expect(cut.table.ended).toBe(1);
  });

  test("a prompt OpenCode delivers after Matter's compaction, in its execution, starts its turn", () => {
    const { heard, actions, table } = run(sent(compacting(fresh(), "msg_c"), "msg_a", "t1"), [
      { type: "session.execution.started", data: at(ROOT) },
      { type: "session.inbox.delivered", data: { ...at(ROOT), inboxID: "msg_c" } },
      { type: "session.compaction.started", data: { ...at(ROOT), reason: "manual" } },
      { type: "session.compaction.ended", data: { ...at(ROOT), reason: "manual" } },
      { type: "session.inbox.delivered", data: { ...at(ROOT), inboxID: "msg_a" } },
      { type: "session.execution.succeeded", data: at(ROOT) },
    ]);
    expect(actions.slice(0, 2)).toEqual([
      { kind: "compacted" },
      { kind: "started", inbox: "msg_a" },
    ]);
    expect(heard.slice(2)).toEqual([
      { kind: "turn-started", turn: "t1" },
      { kind: "turn-ended", turn: "t1", end: { outcome: "completed", checkpoint: "1" } },
    ]);
    expect(table.turn).toEqual({ kind: "idle" });
  });

  test("OpenCode's own compaction in a turn is that turn's, and settles nothing", () => {
    const { heard, actions } = run(running(), [
      { type: "session.compaction.started", data: { ...at(ROOT), reason: "auto" } },
      { type: "session.compaction.ended", data: { ...at(ROOT), reason: "auto" } },
    ]);
    expect(heard).toEqual([
      { kind: "compaction", turn: "t1", state: "running", trigger: "auto" },
      { kind: "compaction", turn: "t1", state: "done", trigger: "auto" },
    ]);
    expect(actions).toEqual([]);
  });
});

describe("subagents and requests", () => {
  const started: Event[] = [
    { type: "session.execution.started", data: at(ROOT) },
    {
      type: "session.tool.input.started",
      data: { ...at(ROOT), assistantMessageID: "m1", id: "c1", name: "subagent" },
    },
    {
      type: "session.tool.called",
      data: {
        ...at(ROOT),
        assistantMessageID: "m1",
        id: "c1",
        input: { description: "Look around" },
      },
    },
    {
      type: "session.tool.progress",
      data: { ...at(ROOT), assistantMessageID: "m1", id: "c1", metadata: { sessionID: CHILD } },
    },
  ];

  test("a subagent running after its parent's turn ended is background work, until it ends", () => {
    const { heard } = run(fresh(), [
      ...started,
      { type: "session.execution.succeeded", data: at(ROOT) },
      { type: "session.execution.started", data: at(CHILD) },
      { type: "session.execution.succeeded", data: at(CHILD) },
    ]);
    expect(heard.filter((event) => (event as { kind: string }).kind === "background")).toEqual([
      { kind: "background", running: true },
      { kind: "background", running: false },
    ]);
  });

  test("an event of a session it never saw start is dropped, but its request is still asked", () => {
    const { heard, actions } = run(fresh(), [
      {
        type: "session.text.delta",
        data: { ...at("ses_other"), assistantMessageID: "m", ordinal: 0, delta: "x" },
      },
      {
        type: "permission.asked",
        data: {
          ...at("ses_other"),
          id: "per_1",
          action: "shell",
          resources: ["ls"],
          source: { type: "tool", id: "c9" },
        },
      },
    ]);
    expect(heard).toEqual([]);
    expect(actions).toEqual([
      {
        kind: "approve",
        session: "ses_other",
        request: expect.objectContaining({ id: "per_1", title: "Run a command", input: "ls" }),
      },
    ]);
    expect((actions[0] as { request: object }).request).not.toHaveProperty("call");
  });

  test("a session never linked to a call withdraws what it asked when it ends", () => {
    const { actions } = run(fresh(), [
      { type: "session.execution.interrupted", data: { ...at("ses_other"), reason: "user" } },
    ]);
    expect(actions).toEqual([{ kind: "withdraw-session", session: "ses_other" }]);
  });

  test("a subagent's session run again for a later call is that call's", () => {
    const again: Event[] = [
      {
        type: "session.tool.input.started",
        data: { ...at(ROOT), assistantMessageID: "m2", id: "c2", name: "subagent" },
      },
      {
        type: "session.tool.called",
        data: { ...at(ROOT), assistantMessageID: "m2", id: "c2", input: {} },
      },
      {
        type: "session.tool.progress",
        data: { ...at(ROOT), assistantMessageID: "m2", id: "c2", metadata: { sessionID: CHILD } },
      },
      {
        type: "session.tool.input.started",
        data: { ...at(CHILD), assistantMessageID: "m3", id: "c3", name: "shell" },
      },
    ];
    const { table, heard } = run(fresh(), [...started, ...again]);
    expect(table.subagents.get(CHILD)).toBe("ses_root/c2");
    expect(heard.at(-1)).toMatchObject({
      kind: "tool",
      call: "ses_child/c3",
      parent: "ses_root/c2",
    });
  });

  test("an empty reasoning ending never clears the text at the same ordinal", () => {
    // OpenCode 2.2.6, iceman-free, fourth fresh first open on 2026-11-12:
    // both text deltas precede the empty reasoning ending, then the whole text.
    const part = { ...at(ROOT), assistantMessageID: "m", ordinal: 0 };
    const first =
      "Hello there!\n\nI can build you a quark: a small app of yours that runs in Matter and changes whenever you ask.\n\nI don't see a line about what you do yet -";
    const last = " could you tell me what you work on, and I'll build you a quark tailored to it?";
    const { heard } = run(fresh(), [
      { type: "session.execution.started", data: at(ROOT) },
      { type: "session.text.delta", data: { ...part, delta: first } },
      { type: "session.text.delta", data: { ...part, delta: last } },
      { type: "session.reasoning.ended", data: { ...part, text: "" } },
      { type: "session.text.ended", data: { ...part, text: first + last } },
    ]);
    expect(heard.slice(1)).toEqual([
      { kind: "text", turn: "opencode:ses_root:1", message: "ses_root/m/text/0", delta: first },
      { kind: "text", turn: "opencode:ses_root:1", message: "ses_root/m/text/0", delta: last },
    ]);
  });

  test("text and thought at the same ordinal each complete their own words", () => {
    const part = { ...at(ROOT), assistantMessageID: "m", ordinal: 0 };
    const { heard } = run(fresh(), [
      { type: "session.execution.started", data: at(ROOT) },
      { type: "session.reasoning.delta", data: { ...part, delta: "Think" } },
      { type: "session.text.delta", data: { ...part, delta: "Hel" } },
      { type: "session.reasoning.ended", data: { ...part, text: "Thinking" } },
      { type: "session.text.ended", data: { ...part, text: "Hello" } },
    ]);
    expect(heard.slice(1)).toEqual([
      {
        kind: "thought",
        turn: "opencode:ses_root:1",
        message: "ses_root/m/thought/0",
        delta: "Think",
      },
      { kind: "text", turn: "opencode:ses_root:1", message: "ses_root/m/text/0", delta: "Hel" },
      {
        kind: "thought",
        turn: "opencode:ses_root:1",
        message: "ses_root/m/thought/0",
        delta: "ing",
      },
      { kind: "text", turn: "opencode:ses_root:1", message: "ses_root/m/text/0", delta: "lo" },
    ]);
  });

  test("a part's ending adds only what didn't stream", () => {
    const part = { ...at(ROOT), assistantMessageID: "m", ordinal: 0 };
    const { heard } = run(fresh(), [
      { type: "session.execution.started", data: at(ROOT) },
      { type: "session.text.delta", data: { ...part, delta: "Hel" } },
      { type: "session.text.ended", data: { ...part, text: "Hello" } },
    ]);
    expect(heard.slice(1)).toEqual([
      { kind: "text", turn: "opencode:ses_root:1", message: "ses_root/m/text/0", delta: "Hel" },
      { kind: "text", turn: "opencode:ses_root:1", message: "ses_root/m/text/0", delta: "lo" },
    ]);
  });
});

test("a fork's cut is the message after its checkpoint's execution, or none at the end", () => {
  const history = [
    { id: "u1", type: "user" },
    { id: "a1", type: "assistant" },
    { id: "i1", type: "idle" },
    { id: "u2", type: "user" },
    { id: "i2", type: "idle" },
  ];
  expect(cutAt(history, "1")).toEqual({ before: "u2" });
  expect(cutAt(history, "2")).toEqual({});
  for (const missing of ["3", "0", "-1", "1.5", "x", ""])
    expect(cutAt(history, missing)).toBeUndefined();
});

test("an MCP tool's server is the longest listed one its action starts with", () => {
  const servers = ["files", "files_extra", "matter"];
  expect(mcpOf("files_extra_read", servers)).toEqual({ server: "files_extra", tool: "read" });
  expect(mcpOf("files_read", servers)).toEqual({ server: "files", tool: "read" });
  expect(mcpOf("matter_", servers)).toBeUndefined();
  expect(mcpOf("shell", servers)).toBeUndefined();
});

test("a call of an MCP tool reports whose tool it is, as its approval does; the engine's own reports none", () => {
  const call = (id: string, name: string): Event[] => [
    {
      type: "session.tool.input.started",
      data: { ...at(ROOT), assistantMessageID: "m1", id, name },
    },
    {
      type: "session.tool.called",
      data: { ...at(ROOT), assistantMessageID: "m1", id, input: { quark: "greeter" } },
    },
  ];
  const { heard } = run(fresh(), [
    { type: "session.execution.started", data: at(ROOT) },
    ...call("c1", "matter_matter_window_open"),
    ...call("c2", "bash"),
  ]);
  const reports = (id: string) =>
    heard.flatMap((event) => {
      const tool = event as { kind: string; call?: string; report?: { mcp?: unknown } };
      return tool.kind === "tool" && tool.call === `${ROOT}/${id}` ? [tool.report] : [];
    });
  expect(reports("c1").map((report) => report?.mcp)).toEqual([
    { server: "matter", tool: "matter_window_open" },
    { server: "matter", tool: "matter_window_open" },
  ]);
  expect(reports("c2").every((report) => report?.mcp === undefined)).toBe(true);
});

test("an answer goes back as OpenCode's decision, a decline always with words", () => {
  expect(replyOf({ option: "once" })).toEqual({ decision: "once" });
  expect(replyOf({ option: "reject", note: " Too risky " })).toEqual({
    decision: "reject",
    message: "Too risky",
  });
  expect(replyOf({ option: "reject" })).toEqual({
    decision: "reject",
    message: "The person declined this.",
  });
  expect(replyOf({ option: "reject", unasked: true })).toEqual({
    decision: "reject",
    message: "This conversation's mode doesn't allow it.",
  });
  // Withdrawn or ended first: OpenCode stops the turn, as Cancel does.
  expect(replyOf({ cancelled: true })).toEqual({ decision: "reject" });
});

/** The form OpenCode 2.2.6 made for one call of its `question` tool asking
 * two things, as it sent it: a single choice and several, each taking an
 * answer that is none of its options. */
const asked = {
  id: "frm_1c4f785f80015G8HwIlJZOOpY0",
  sessionID: ROOT,
  title: "Questions",
  metadata: {
    kind: "question",
    tool: { messageID: "msg_1c4f77cd7001i4IaTLoryBXK5O", id: "chatcmpl-tool-90797b2e27fb0aac" },
  },
  fields: [
    {
      key: "q0",
      title: "Route",
      description: "Which route should we use?",
      type: "string",
      options: [
        { value: "Alpha", label: "Alpha", description: "Take the quiet route." },
        { value: "Beta", label: "Beta", description: "Take the scenic route." },
        { value: "Gamma", label: "Gamma", description: "Take the direct route." },
      ],
      custom: true,
    },
    {
      key: "q1",
      title: "Extras",
      description: "Which extras should we include?",
      type: "multiselect",
      options: [
        { value: "Maps", label: "Maps", description: "Include printed maps." },
        { value: "Snacks", label: "Snacks", description: "Include trail snacks." },
        { value: "Water", label: "Water", description: "Include bottled water." },
      ],
      custom: true,
    },
  ],
} satisfies Parameters<typeof questionOf>[0];

test("the question tool's form is choices that take the person's own words, each its header over its question, with no words of the form's own", () => {
  expect(questionOf(asked, `${ROOT}/chatcmpl-tool-90797b2e27fb0aac`)).toEqual({
    kind: "agent",
    id: asked.id,
    call: `${ROOT}/chatcmpl-tool-90797b2e27fb0aac`,
    fields: [
      {
        key: "q0",
        title: "Route",
        description: "Which route should we use?",
        required: false,
        kind: "choice",
        options: [
          { value: "Alpha", title: "Alpha", description: "Take the quiet route." },
          { value: "Beta", title: "Beta", description: "Take the scenic route." },
          { value: "Gamma", title: "Gamma", description: "Take the direct route." },
        ],
        own: true,
      },
      {
        key: "q1",
        title: "Extras",
        description: "Which extras should we include?",
        required: false,
        kind: "choices",
        options: [
          { value: "Maps", title: "Maps", description: "Include printed maps." },
          { value: "Snacks", title: "Snacks", description: "Include trail snacks." },
          { value: "Water", title: "Water", description: "Include bottled water." },
        ],
        own: true,
      },
    ],
  });
  // A question with no header reads as the question itself, never as its field's key.
  const bare = {
    key: "q0",
    description: "Which route should we use?",
    type: "string" as const,
    options: [{ value: "Alpha", label: "Alpha" }],
  };
  const unheaded = questionOf({ ...asked, fields: [bare] })?.fields[0];
  expect(unheaded).toMatchObject({ title: "Which route should we use?" });
  expect(unheaded).not.toHaveProperty("description");
  // Any other form's title is what it asks; a default that is none of the options isn't a pick.
  const { metadata: _metadata, ...other } = asked;
  const route = {
    key: "q0",
    type: "string" as const,
    options: [{ value: "Beta", label: "Beta" }],
  };
  const trip = questionOf({ ...other, title: "Trip", fields: [{ ...route, default: "Delta" }] });
  expect(trip).toMatchObject({
    kind: "confirmation",
    message: "Trip",
    fields: [{ kind: "choice" }],
  });
  expect(trip?.fields[0]).not.toHaveProperty("default");
  const closed = questionOf({ ...other, fields: [{ ...route, default: "Beta" }] });
  expect(closed?.fields[0]).toMatchObject({ default: "Beta" });
  expect(closed?.fields[0]).not.toHaveProperty("own");
});

test("a form's question names the call that asked once Matter has reported that call, and is the agent's own only then", () => {
  const tool = asked.metadata.tool.id;
  const created = { type: "form.created", data: { form: asked } } as const;
  const asking = (actions: readonly Action[]) =>
    actions.flatMap((action) => (action.kind === "ask" ? [action.question.call] : []));
  const kinds = (actions: readonly Action[]) =>
    actions.flatMap((action) => (action.kind === "ask" ? [action.question.kind] : []));
  // Metadata that names a call Matter never saw makes no question an agent may answer.
  expect(asking(run(fresh(), [created]).actions)).toEqual([undefined]);
  expect(kinds(run(fresh(), [created]).actions)).toEqual(["confirmation"]);
  const called = run(sent(fresh(), "msg_a", "t1"), [
    { type: "session.execution.started", data: at(ROOT) },
    { type: "session.inbox.delivered", data: { ...at(ROOT), inboxID: "msg_a" } },
    {
      type: "session.tool.input.started",
      data: { ...at(ROOT), assistantMessageID: "msg_1", id: tool, name: "question" },
    },
    created,
  ]);
  expect(asking(called.actions)).toEqual([`${ROOT}/${tool}`]);
  expect(kinds(called.actions)).toEqual(["agent"]);
});

test("a form's reply goes as OpenCode reads it: own words as a value, a decline with words, a withdrawn card with none", () => {
  const form = `/api/session/${ROOT}/form/${asked.id}`;
  // As recorded: a string for the single choice, strings for the several.
  expect(
    formReply(form, {
      action: "accept",
      content: { q0: "Beta", q1: { picked: ["Maps"], own: "Bring a compass of my own." } },
    }),
  ).toEqual({
    method: "POST",
    path: `${form}/reply`,
    body: { answer: { q0: "Beta", q1: ["Maps", "Bring a compass of my own."] } },
  });
  expect(
    formReply(form, {
      action: "accept",
      content: { q0: { own: "I would prefer the riverside path." }, q1: ["Maps", "Water"] },
    }).body,
  ).toEqual({ answer: { q0: "I would prefer the riverside path.", q1: ["Maps", "Water"] } });
  // OpenCode's turn goes on after a form cancelled with words, and stops on one without.
  expect(formReply(form, { action: "decline" })).toEqual({
    method: "DELETE",
    path: `${form}?message=The%20person%20declined%20to%20answer.`,
  });
  expect(formReply(form, { action: "cancel" })).toEqual({ method: "DELETE", path: form });
});

test("an answer goes with its values alone, and one OpenCode refuses is cancelled with its words, said cancelled only once it is, or that it couldn't be", () => {
  const form = `/api/session/${ROOT}/form/${asked.id}`;
  // A field with no own words gets an offered value, whoever answered.
  expect(
    formReply(form, { action: "accept", content: { q0: "Beta" }, note: "Code's agent answered." })
      .body,
  ).toEqual({ answer: { q0: "Beta" } });
  // Gone or settled meanwhile: nothing more to do, and nothing cancelled.
  const cancels: string[] = [];
  const cancel = (fails?: string) => (path: string) =>
    Effect.sync(() => cancels.push(path)).pipe(
      Effect.andThen(fails ? Effect.fail(fails) : Effect.void),
    );
  const after = (status: number, report: string, fails?: string) =>
    Effect.runSync(afterRefusedAnswer(form, { status, report }, cancel(fails), String));
  expect(after(404, "Form.NotFoundError: gone")).toBeUndefined();
  expect(after(409, "Form.AlreadySettledError: x")).toBeUndefined();
  expect(cancels).toEqual([]);
  const report = "Form.InvalidAnswerError: Form field is too long: q0";
  const deleted = `${form}?message=${encodeURIComponent(`The answer couldn't be delivered: ${report}`)}`;
  // Said cancelled only once OpenCode took the cancel.
  expect(after(400, report)).toEqual({
    kind: "notice",
    severity: "warning",
    text: `OpenCode didn't take the answer to its question (${report}), so Matter cancelled the question.`,
  });
  expect(cancels).toEqual([deleted]);
  // A cancel that fails says so, and the way out.
  expect(after(400, report, "OpenCode isn't answering")).toEqual({
    kind: "notice",
    severity: "warning",
    text: `OpenCode didn't take the answer to its question (${report}), and Matter couldn't cancel it (OpenCode isn't answering): Stop ends the turn.`,
  });
  expect(cancels).toEqual([deleted, deleted]);
});

test("a form is Matter's question, unless it holds a field Matter's card can't draw", () => {
  const form = (fields: unknown[]) =>
    ({ id: "frm_1", sessionID: ROOT, title: "Questions", fields }) as Parameters<
      typeof questionOf
    >[0];
  expect(
    questionOf(
      form([
        {
          key: "q0",
          type: "string",
          title: "Tea or coffee?",
          options: [{ value: "tea", label: "Tea" }],
        },
        { key: "q1", type: "integer", minimum: 1, maximum: "Infinity" },
        { key: "q2", type: "multiselect", options: [{ value: "a", label: "A" }], maxItems: 1 },
      ]),
    ),
  ).toEqual({
    kind: "confirmation",
    id: "frm_1",
    message: "Questions",
    fields: [
      {
        key: "q0",
        title: "Tea or coffee?",
        required: false,
        kind: "choice",
        options: [{ value: "tea", title: "Tea" }],
      },
      { key: "q1", title: "q1", required: false, kind: "number", integer: true, minimum: 1 },
      {
        key: "q2",
        title: "q2",
        required: false,
        kind: "choices",
        options: [{ value: "a", title: "A" }],
        maxItems: 1,
      },
    ],
  });
  for (const field of [
    { key: "x", type: "external" },
    { key: "x", type: "string", hidden: true },
    { key: "x", type: "boolean", when: [{}] },
  ])
    expect(questionOf(form([field]))).toBeUndefined();
});

/** What OpenCode does with `action` on `resource` under the agent's rules,
 * then the session's: the last rule that matches decides. */
const decides = (rules: readonly Rule[], action: string, resource = "x") => {
  const glob = (pattern: string, value: string) =>
    new RegExp(
      `^${pattern
        .split("*")
        .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*")}$`,
    ).test(value);
  const build: Rule[] = [{ action: "*", resource: "*", effect: "allow" }];
  return [...build, ...rules]
    .filter((rule) => glob(rule.action, action) && glob(rule.resource, resource))
    .at(-1)?.effect;
};

test("each mode asks before what it doesn't let run alone", () => {
  const table = (rules: readonly Rule[]) =>
    Object.fromEntries(
      ["shell", "edit", "read", "external_directory", "webfetch", "files_write"].map((action) => [
        action,
        decides(rules, action),
      ]),
    );
  expect(table(MODES["full-access"].rules)).toEqual({
    shell: "allow",
    edit: "allow",
    read: "allow",
    external_directory: "allow",
    webfetch: "allow",
    files_write: "allow",
  });
  expect(table(MODES["auto-edit"].rules)).toEqual({
    shell: "ask",
    edit: "allow",
    read: "allow",
    external_directory: "ask",
    webfetch: "allow",
    files_write: "allow",
  });
  expect(table(MODES.supervised.rules)).toEqual({
    shell: "ask",
    edit: "ask",
    read: "allow",
    external_directory: "allow",
    webfetch: "ask",
    files_write: "ask",
  });
  expect(table(MODES.plan.rules)).toEqual({
    shell: "ask",
    edit: "deny",
    read: "allow",
    external_directory: "ask",
    webfetch: "ask",
    files_write: "ask",
  });
  // The plan agent's own plan file stays its to write, and no other.
  const own = { action: "edit", resource: "/plans/*", effect: "allow" } as const;
  const plan = planRules(MODES.plan, [{ action: "edit", resource: "*", effect: "deny" }, own]);
  expect([decides(plan, "edit", "/plans/a.md"), decides(plan, "edit", "/work/a.md")]).toEqual([
    "allow",
    "deny",
  ]);
  expect(planRules(MODES.supervised, [own])).toBe(MODES.supervised.rules);
  for (const mode of ["full-access", "auto-edit", "supervised", "plan"] as const)
    for (const path of [".env", ".env.local", "/elsewhere/.env", "/elsewhere/.env.local"])
      expect(decides(MODES[mode].rules, "read", path)).toBe(
        mode === "full-access" ? "allow" : "ask",
      );
  for (const [path, read] of [
    ["file.ts", "allow"],
    ["/elsewhere/file.ts", "allow"],
    [".env", "ask"],
    ["/elsewhere/.env.local", "ask"],
  ] as const) {
    expect(decides(MODES.supervised.rules, "read", path)).toBe(read);
    expect(decides(MODES.supervised.rules, "edit", path)).toBe("ask");
    expect(decides(MODES.supervised.rules, "shell", path)).toBe("ask");
  }
  expect(postureOf("bypassPermissions")).toBeUndefined();
  expect(postureOf("toString")).toBeUndefined();
});

test("a supervised read of an outside .env asks only for the read, not the folder too", () => {
  expect(
    ["external_directory", "read"].filter(
      (action) => decides(MODES.supervised.rules, action, "/elsewhere/.env") === "ask",
    ),
  ).toEqual(["read"]);
});

test("the server's address and password are read from its lines, and events from frames split anywhere", () => {
  expect(
    listened("noise\nserver listening on http://127.0.0.1:35349\nserver password p_w-1\n"),
  ).toEqual({ url: "http://127.0.0.1:35349", password: "p_w-1" });
  expect(listened("server listening on http://127.0.0.1:35349\n")).toBeUndefined();
  // A line still arriving isn't read: its password may go on in the next piece.
  expect(listened("server listening on http://127.0.0.1:1\nserver password abc")).toBeUndefined();
  expect(listened("server listening on http://0.0.0.0:1\nserver password x\n")).toBeUndefined();
  const first = sseFrames('data: {"a":1}\n\ndata: {"b"');
  expect(first).toEqual({ frames: ['{"a":1}'], rest: 'data: {"b"' });
  expect(sseFrames(`${first.rest}:2}\r\n\r\n: comment\n\n`)).toEqual({
    frames: ['{"b":2}'],
    rest: "",
  });
});

test.each(["ECONNREFUSED", "ENOTFOUND", "EAI_NONAME", "ERR_NAME_NOT_RESOLVED"])(
  "a provider transport %s ends the turn and cancels OpenCode's retry",
  (code) => {
    const table = tableOf(ROOT, 0, new Map(), [], "/work", new Map([["local/qwen", "Qwen"]]));
    const {
      heard,
      actions,
      table: ended,
    } = run(sent(table, "inbox", "turn"), [
      { type: "session.execution.started", data: at(ROOT) },
      { type: "session.inbox.delivered", data: { ...at(ROOT), inboxID: "inbox" } },
      {
        type: "session.step.started",
        data: { ...at(ROOT), model: { providerID: "local", id: "qwen" } },
      },
      {
        type: "session.retry.scheduled",
        data: { ...at(ROOT), error: { type: "provider.transport", message: `connect ${code}` } },
      },
      { type: "session.execution.interrupted", data: { ...at(ROOT), reason: "aborted" } },
    ]);
    expect(heard).toEqual([
      { kind: "turn-started", turn: "turn" },
      {
        kind: "turn-ended",
        turn: "turn",
        end: {
          outcome: "failed",
          cause: "modelUnreachable",
          said: "Qwen couldn't be reached",
          report: `provider.transport: connect ${code}`,
        },
      },
    ]);
    expect(actions).toContainEqual({ kind: "interrupt", session: ROOT });
    expect(ended.turn.kind).toBe("idle");
  },
);
test.each(["ETIMEDOUT", "EAI_AGAIN", "overloaded"])(
  "a transport %s keeps its retries",
  (message) => {
    expect(
      run(fresh(), [
        {
          type: "session.retry.scheduled",
          data: { ...at(ROOT), error: { type: "provider.transport", message } },
        },
      ]).heard,
    ).toEqual([{ kind: "retrying", unreachable: false }]);
  },
);
test.each([
  // Shown inside the folder by the machine's own separator.
  ["read", { path: "/work/src/tides.js" }, `Read ${join("src", "tides.js")}`],
  ["write", { filePath: "/work/tides.js" }, "Write tides.js"],
  ["edit", { path: "/work/tides.js" }, "Edit tides.js"],
  ["glob", { pattern: "*.ts", path: "/work/src" }, "Find *.ts in src"],
  ["grep", { pattern: "tide", path: "/work" }, "Search tide in /work"],
  ["shell", { command: "pwd", description: "Check the folder" }, "Check the folder"],
  ["question", {}, "Ask a question"],
  ["webfetch", { url: "https://example.test" }, "Fetch https://example.test"],
  ["custom_tool", { path: "/work/foo" }, "custom_tool"],
])("%s reads as the same act on every engine", (name, input, title) => {
  const { heard } = run(fresh(), [
    {
      type: "session.tool.input.started",
      data: { ...at(ROOT), assistantMessageID: "m", id: "call", name },
    },
    {
      type: "session.tool.called",
      data: { ...at(ROOT), assistantMessageID: "m", id: "call", input },
    },
  ]);
  expect(heard.at(-1)).toMatchObject({ kind: "tool", report: { title } });
});

test.each([
  "ECONNREFUSED: Unable to connect. Is the computer able to access the url?",
  "Can't reach never-resolves.invalid. Check the network connection. (getaddrinfo ENOTFOUND never-resolves.invalid)",
])("OpenCode 2.2.6's recorded transport message ends its retry: %s", (message) => {
  const { heard, actions } = run(sent(fresh(), "inbox", "t"), [
    { type: "session.execution.started", data: at(ROOT) },
    { type: "session.inbox.delivered", data: { ...at(ROOT), inboxID: "inbox" } },
    {
      type: "session.retry.scheduled",
      data: { ...at(ROOT), error: { type: "provider.transport", message } },
    },
  ]);
  expect(heard.at(-1)).toMatchObject({ kind: "turn-ended", end: { cause: "modelUnreachable" } });
  expect(actions).toContainEqual({ kind: "interrupt", session: ROOT });
});
