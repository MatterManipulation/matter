type LiveEngineId = "claude" | "codex";

import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import {
  APP_DOCUMENT,
  APP_RESOURCE,
  APP_TEXT,
  type Check,
  crossSubagentText,
  LiveAgent,
  OUTSIDE_APP_TEXT,
  OUTSIDE_SERVER,
  PLAN_TEXT,
  PROBE_TEXT,
  QUARK_PROBE_TEXT,
  type QuarkProbe,
  SUBAGENT_TEXT,
  THINK_TEXT,
} from "../scripts/agent-live-checks.ts";
import { engineSpec } from "../src/agent/engines.ts";
import type { ToAgent } from "../src/agent/protocol.ts";
import type { QuarkAgentOwner } from "../src/agent/quark-sessions.ts";
import type { AgentView, EngineView, Entry, SessionView } from "../src/agent/view.ts";
import type { Delivery } from "../src/home/transcript.ts";

/** Short enough that a check that waits for nothing fails at once. */
const QUICK = { reply: 500, install: 500, commands: 500, stop: 500 };
/** One life of a quark's agent, as main's news of it names it. */
const addressOf = ({ installation, key }: QuarkAgentOwner) =>
  ({ kind: "quark", installation, key, record: "life-1" }) as const;

type Fault =
  | "late news"
  | "settled news"
  | "wrong token"
  | "wrong engine"
  | "no reply"
  | "cancelled close"
  | "wrong reason"
  | "stops Matter"
  | "foreign subagent work"
  | "report lost";

/** The agent process as main sees it, over its protocol, with no engine:
 * Claude does all it is asked; Codex connects and runs turns, but calls no
 * tool, says and thinks nothing, proposes no plan, can't compact and
 * refuses the steer. The conversation is one, so Codex's turns follow Claude's. */
function stubAgent(words: Record<LiveEngineId, string>, fault?: Fault) {
  const conversation = new Map<string, Entry>();
  let matterSeq = 0;
  let engine: LiveEngineId | undefined;
  let running: string | undefined;
  let mode: string | undefined;
  let quark: { owner: QuarkAgentOwner; turn?: string; seq: number; readOnly?: boolean } | undefined;
  let calledFromFolder = false;
  const probe: QuarkProbe = {
    folder: "/live-quark",
    token: "quark-token",
    word: "probe-quark",
    calledFromFolder: () => calledFromFolder,
  };
  const live: LiveAgent = new LiveAgent((message) => queueMicrotask(() => answer(message)), QUICK);
  const write = (...entries: Entry[]) => {
    for (const entry of entries) conversation.set(entry.id, entry);
    live.receive({ type: "matter-change", change: { seq: ++matterSeq, feed: "f", entries } });
  };
  const view = (connection: SessionView["connection"]): AgentView => {
    const installed: EngineView = {
      program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
      get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
      install: { state: "installed", version: "1.0.0" },
      signIn: { state: "idle" },
    };
    return {
      engines: {
        claude: installed,
        codex: installed,
        opencode: installed,
        pi: installed,
        antigravity: installed,
      },
      session: engine
        ? {
            engine,
            auth: { state: "signedIn", label: "Plan" },
            connection,
            options: [],
            running: running !== undefined,
            queued: [],
            approvals: [],
            questions: [],
            commands: [{ name: "compact" }],
            ...(mode ? { mode: { current: mode, values: [] } } : {}),
          }
        : null,
    };
  };
  const show = (connection: SessionView["connection"]) =>
    live.receive({ type: "view", view: view(connection) });
  const at = 1;
  const user = (
    text: string,
    turn: string,
    delivery: Delivery = { state: "accepted", turn },
  ): Extract<Entry, { kind: "user" }> => ({ kind: "user", id: randomUUID(), at, text, delivery });
  function answer(message: ToAgent) {
    const works = engine === "claude";
    const done = (id: string, value?: unknown) =>
      live.receive({ type: "quark-agent-done", id, reply: { ok: true, value } });
    const news = (entries: Entry[], settled = false) => {
      if (!quark) throw new Error("No quark agent");
      live.receive({
        type: "quark-agent-change",
        change: { owner: addressOf(quark.owner), seq: ++quark.seq, feed: "f", entries, settled },
      });
    };
    if (message.type === "quark-agent") {
      const { request, owner, id } = message;
      if (request.op === "get") {
        quark = { owner, seq: 0, readOnly: request.descriptor?.access === "read" };
        calledFromFolder =
          request.token === probe.token &&
          fault !== "wrong token" &&
          request.descriptor?.folder === probe.folder;
        done(id, {
          seq: 0,
          entries: [],
          view: {
            ...view({ state: "stopped" }).session,
            engine: fault === "wrong engine" ? "codex" : engine,
          },
          settled: true,
        });
      } else if (request.op === "send") {
        const turn = randomUUID();
        const entry: Entry = {
          ...user(request.message.text, turn, { state: "sending", turn }),
          id: request.message.id,
        };
        if (fault === "late news") done(id);
        news([entry], fault === "settled news");
        if (fault !== "late news") done(id);
        if (quark?.readOnly && engine) {
          // One made read-only answers in its engine's read-only mode, and
          // still calls Matter's tools.
          const called: Entry[] =
            works && request.message.text === PROBE_TEXT
              ? [
                  {
                    kind: "tool",
                    engine,
                    id: randomUUID(),
                    at,
                    turn,
                    title: "matter_live_probe",
                    status: "completed",
                  },
                ]
              : [];
          live.receive({
            type: "quark-agent-change",
            change: {
              owner: addressOf(quark.owner),
              seq: ++quark.seq,
              feed: "f",
              entries: [
                { ...entry, delivery: { state: "accepted", turn } },
                ...called,
                { kind: "turn", id: turn, at, engine, outcome: "completed" },
              ],
              settled: true,
              view: {
                ...(view({ state: "ready" }).session as SessionView),
                mode: { current: engineSpec(engine).readOnlyMode, values: [] },
              },
            },
          });
        } else if (request.message.text === QUARK_PROBE_TEXT) {
          news(
            [
              { ...entry, delivery: { state: "accepted", turn } },
              {
                kind: "tool",
                engine: "claude",
                id: randomUUID(),
                at,
                turn,
                title: "matter_live_probe",
                status: "completed",
              },
              {
                kind: "agent",
                engine: engine ?? "claude",
                id: randomUUID(),
                at,
                turn,
                text: fault === "no reply" ? "" : probe.word,
              },
              { kind: "turn", id: turn, at, engine: engine ?? "claude", outcome: "completed" },
            ],
            true,
          );
        } else {
          if (quark) quark.turn = turn;
          news([
            {
              kind: "tool",
              engine: "claude",
              id: randomUUID(),
              at,
              turn,
              title: "matter_live_probe",
              status: "in_progress",
            },
          ]);
        }
      }
      return;
    }
    if (message.type === "quark-agents-close") {
      if (quark?.turn) {
        news(
          [
            {
              kind: "turn",
              id: quark.turn,
              at,
              engine: engine ?? "claude",
              outcome: fault === "cancelled close" ? "cancelled" : "interrupted",
              reason:
                fault === "wrong reason" ? "Matter quit" : `${quark.owner.quark.title} stopped`,
            },
          ],
          true,
        );
        quark.turn = undefined;
      }
      if (fault === "stops Matter" && running) {
        const stale = view({ state: "ready" });
        if (stale.session) stale.session.running = false;
        live.receive({ type: "view", view: stale });
      }
      done(message.id);
      return;
    }
    if (message.type === "set-access") return done(message.id);
    // Claude's app reads and calls through it; Codex showed none.
    if (message.type === "conversation" && message.item.kind === "app") {
      const { request } = message.item;
      const refuse = (code: string) =>
        live.receive({
          type: "quark-agent-done",
          id: message.id,
          reply: { ok: false, problem: { code, message: "Refused" } },
        });
      if (!works || !engine) return refuse("APP_UNKNOWN");
      const identity = {
        digest: "1".repeat(64),
        declared: "the project's .mcp.json",
        reached: "node",
      };
      const app = { engine, session: "probe-session", server: OUTSIDE_SERVER, identity };
      if (request.op === "document" && conversation.get(request.call)?.kind !== "tool")
        return refuse("APP_UNKNOWN");
      if (request.op === "document")
        return done(message.id, { app, resource: { uri: APP_RESOURCE, text: APP_DOCUMENT } });
      if (request.op === "close") return done(message.id, undefined);
      if (request.app.session !== app.session) return refuse("APP_SESSION_CHANGED");
      if (request.app.identity.digest !== identity.digest) return refuse("APP_SERVER_CHANGED");
      return done(message.id, { content: [{ type: "text", text: "tick probe" }] });
    }
    const act = message.type === "conversation" && message.item.kind === "act" && message.item.act;
    if (act && act.op === "set-mode") {
      mode = act.mode;
      show({ state: "ready" });
      return done(message.id);
    }
    if (act && act.op === "implement") {
      if (engine) mode = engineSpec(engine).modes.own;
      running = randomUUID();
      show({ state: "ready" });
      return done(message.id);
    }
    if (act && act.op === "compact") {
      if (!works)
        return live.receive({
          type: "quark-agent-done",
          id: message.id,
          reply: { ok: false, problem: { message: "It can't compact" } },
        });
      write({
        kind: "compaction",
        id: randomUUID(),
        at,
        turn: null,
        state: "done",
        engine: "claude",
      });
      return done(message.id);
    }
    if (message.type === "choose") {
      engine = message.engine as LiveEngineId;
      // The view that shows it, then its answer, as the agent sends them.
      show({ state: "stopped" });
      return done(message.id, "applied");
    }
    if (message.type === "open") show({ state: "ready" });
    const asked =
      message.type === "conversation" && message.item.kind === "window"
        ? message.item.request
        : undefined;
    if (asked?.op === "stop") {
      if (running) {
        write({ kind: "turn", id: running, at, engine: engine ?? "claude", outcome: "cancelled" });
        running = undefined;
        show({ state: "ready" });
      }
      if (message.type === "conversation") done(message.id);
    }
    if (asked?.op !== "send" || message.type !== "conversation" || !engine) return;
    done(message.id);
    const turn = randomUUID();
    if (asked.text === APP_TEXT || asked.text === OUTSIDE_APP_TEXT) {
      write(user(asked.text, turn));
      const outside = asked.text === OUTSIDE_APP_TEXT;
      if (works)
        write({
          kind: "tool",
          engine: "claude",
          id: randomUUID(),
          at,
          turn,
          title: `mcp__${outside ? OUTSIDE_SERVER : "matter"}__matter_live_app`,
          status: "completed",
          ...(outside
            ? {
                app: {
                  server: OUTSIDE_SERVER,
                  digest: "1".repeat(64),
                  resource: APP_RESOURCE,
                  session: "probe-session",
                  result: { content: [{ type: "text", text: words[engine] }] },
                },
              }
            : {}),
        });
      write({ kind: "turn", id: turn, at, engine, outcome: "completed" });
    } else if (asked.text === PROBE_TEXT) {
      write(user(asked.text, turn));
      if (works)
        write(
          {
            kind: "tool",
            engine: "claude",
            id: randomUUID(),
            at,
            turn,
            title: "mcp__matter__matter_live_probe",
            status: "completed",
          },
          { kind: "agent", id: randomUUID(), at, turn, text: words[engine], engine },
        );
      write({ kind: "turn", id: turn, at, engine, outcome: "completed" });
    } else if (
      asked.text === crossSubagentText("codex") ||
      asked.text === crossSubagentText("claude")
    ) {
      write(user(asked.text, turn));
      // Claude's subagent on Codex, its step Codex's, under its call.
      if (works) {
        const call = randomUUID();
        write(
          {
            kind: "tool",
            engine,
            id: call,
            at,
            turn,
            title: "Current folder",
            status: "completed",
            subagent: {
              description: "Current folder",
              runs: { engine: "codex", model: "gpt-6" },
              state: "done",
            },
          },
          {
            kind: "agent",
            id: randomUUID(),
            at,
            turn,
            parent: call,
            text: "/live/workshop",
            engine: fault === "foreign subagent work" ? "claude" : "codex",
          },
        );
        if (fault !== "report lost")
          write({
            kind: "agent",
            id: randomUUID(),
            at,
            turn,
            text: "It is /live/workshop",
            engine,
          });
      }
      write({ kind: "turn", id: turn, at, engine, outcome: "completed" });
    } else if (
      asked.text === THINK_TEXT ||
      asked.text === PLAN_TEXT ||
      asked.text === SUBAGENT_TEXT ||
      asked.text.startsWith("Review the code of")
    ) {
      write(user(asked.text, turn));
      if (works && asked.text === THINK_TEXT)
        write({ kind: "thought", id: randomUUID(), at, turn, text: "9.9 has more tenths", engine });
      if (works && asked.text === PLAN_TEXT)
        write({
          kind: "proposal",
          id: randomUUID(),
          at,
          turn,
          text: "1. Write NOTES.md",
          state: "open",
          engine,
        });
      if (works && asked.text.startsWith("Review the code of"))
        write({
          kind: "tool",
          engine,
          id: randomUUID(),
          at,
          turn,
          title: "Task",
          status: "in_progress",
          subagent: { state: "running" },
        } as Entry);
      if (works && asked.text === SUBAGENT_TEXT)
        write({
          kind: "tool",
          engine,
          id: randomUUID(),
          at,
          turn,
          title: "Task",
          status: "completed",
          subagent: { description: "Find the directory", state: "done" },
        });
      write({ kind: "turn", id: turn, at, engine, outcome: "completed" });
    } else if (asked.text.includes("STEERED") && running) {
      write(
        user(
          asked.text,
          running,
          works
            ? { state: "accepted", turn: running, steered: true }
            : { state: "rejected", reason: "The engine can't take it into the turn" },
        ),
      );
    } else {
      running = turn;
      show({ state: "ready" });
      write(user(asked.text, turn), {
        kind: "tool",
        engine: "claude",
        id: randomUUID(),
        at,
        turn,
        title: "matter_live_probe",
        status: "in_progress",
      });
    }
  }
  return { live, probe };
}

test("each engine is checked on what it did itself, never on another engine's earlier entries", async () => {
  const words: Record<LiveEngineId, string> = { claude: "probe-claude", codex: "probe-codex" };
  const { live, probe } = stubAgent(words);
  const checks: Check[] = [];
  for (const engine of ["claude", "codex"] as const)
    await live.checkEngine(engine, words[engine], probe, (check) => checks.push(check));
  const outcomes = (engine: LiveEngineId) =>
    checks.filter((check) => check.engine === engine).map(({ ok }) => ok);
  const failed = (engine: LiveEngineId) =>
    checks.filter((check) => check.engine === engine && !check.ok).map(({ name }) => name);
  expect(outcomes("claude")).toEqual(Array(31).fill(true));
  // Codex reads no server from the folder here: it checks only Matter's own.
  expect(failed("codex")).toEqual([
    "review in the background",
    "tool call through MCP",
    "a real prompt",
    "no app on Matter's own server",
    "subagent on claude",
    "steer",
    "thinking",
    "plan card",
    "Compact",
    "read-only agent calls Matter's tools",
  ]);
});

test.each<Fault>([
  "late news",
  "settled news",
  "wrong token",
  "wrong engine",
  "no reply",
  "cancelled close",
  "wrong reason",
  "stops Matter",
])("a quark's %s fails the live check", async (fault) => {
  const { live, probe } = stubAgent({ claude: "probe-claude", codex: "probe-codex" }, fault);
  const checks: Check[] = [];
  await live.checkEngine("claude", "probe-claude", probe, (check) => checks.push(check));
  expect(checks.some((check) => !check.ok)).toBe(true);
});

test.each<Fault>(["foreign subagent work", "report lost"])(
  "a subagent on the other engine whose %s fails its check",
  async (fault) => {
    const { live, probe } = stubAgent({ claude: "probe-claude", codex: "probe-codex" }, fault);
    const checks: Check[] = [];
    await live.checkEngine("claude", "probe-claude", probe, (check) => checks.push(check));
    expect(checks.filter((check) => !check.ok).map(({ name }) => name)).toEqual([
      "subagent on codex",
    ]);
  },
);
