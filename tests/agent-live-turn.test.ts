import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { expect } from "vitest";
import { LiveTurn, liveEffort, liveModel } from "../scripts/agent-live-turn.ts";
import type { AgentView, Entry, OptionView, SessionView } from "../src/agent/view.ts";

const values = (...ids: string[]) => ids.map((value) => ({ value, name: value }));

it.effect("paid probes select inexpensive catalogue families instead of the default", () =>
  Effect.sync(() => {
    expect(liveModel("claude", values("default", "opus", "haiku", "sonnet"))).toBe("haiku");
    expect(liveModel("codex", values("gpt-6.1-sol", "gpt-6-astra", "gpt-6-luna"))).toBe(
      "gpt-6-luna",
    );
    expect(liveModel("pi", values("anthropic/claude-opus-5", "anthropic/claude-haiku-4-5"))).toBe(
      "anthropic/claude-haiku-4-5",
    );
  }),
);

it.effect("OpenCode probes select only an explicitly free OpenCode model", () =>
  Effect.sync(() => {
    expect(
      liveModel(
        "opencode",
        values("default", "other/cheap-free", "opencode/paid", "opencode/flash-free"),
      ),
    ).toBe("opencode/flash-free");
    expect(() => liveModel("opencode", values("default", "opencode/paid"))).toThrow(
      "No known cheap model",
    );
  }),
);

it.effect("unfamiliar paid catalogues are refused before sending a prompt", () =>
  Effect.sync(() => {
    expect(() => liveModel("codex", values("gpt-6-astra"))).toThrow("No known cheap model");
  }),
);

it.effect("effort uses the lowest offered level regardless of catalogue order", () =>
  Effect.sync(() => {
    const option = (ids: string[]): OptionView => ({
      id: "effort",
      name: "Effort",
      current: "default",
      values: values(...ids),
    });
    expect(liveEffort(option(["default", "high", "low", "medium"]))).toBe("low");
    expect(liveEffort(option(["default", "minimal", "off", "low"]))).toBe("off");
    expect(liveEffort(option(["default", "medium", "none", "low"]))).toBe("none");
    expect(() => liveEffort(option(["default", "unknown"]))).toThrow("No known lowest effort");
  }),
);

it.effect.each([
  { engine: "claude", stop: true },
  { engine: "codex", stop: false },
] as const)("the smoke probe uses the chosen engine and optional Stop (%o)", ({ engine, stop }) =>
  Effect.gen(function* () {
    const secondReached = yield* Deferred.make<void>();
    let stopped = false;
    let seq = 0;
    let sent = 0;
    let secondTurn = "";
    const session: SessionView = {
      engine,
      auth: { state: "signedIn", label: "Test" },
      connection: { state: "ready" },
      running: false,
      queued: [],
      approvals: [],
      questions: [],
      commands: [],
      options: [
        {
          id: "model",
          name: "Model",
          current: engine === "codex" ? "engine-default" : "default",
          values: engine === "codex" ? values("engine-default") : values("default", "haiku"),
        },
      ],
    };
    const installed = {
      program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
      get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
      install: { state: "installed", version: "1" },
      signIn: { state: "idle" },
    } as const;
    const view: AgentView = {
      session,
      engines: {
        claude: installed,
        codex: installed,
        opencode: installed,
        pi: installed,
        antigravity: installed,
      },
    };
    const news = (...entries: Entry[]) =>
      probe.receive({ type: "matter-change", change: { seq: ++seq, feed: "f", entries } });
    const probe = new LiveTurn((message) =>
      queueMicrotask(() => {
        if (message.type === "choose") {
          // The view that shows it, then its answer, as the agent sends them.
          probe.receive({ type: "view", view });
          probe.receive({
            type: "quark-agent-done",
            id: message.id,
            reply: { ok: true, value: "applied" },
          });
          return;
        }
        if (message.type === "set-access") {
          probe.receive({ type: "quark-agent-done", id: message.id, reply: { ok: true } });
          return;
        }
        if (message.type !== "conversation" || message.item.kind !== "window") return;
        const request = message.item.request;
        if (request.op === "set-option") {
          expect(engine).toBe("claude");
          session.options = session.options.map((one) => ({ ...one, current: request.value }));
          probe.receive({ type: "view", view });
        }
        if (request.op === "send") {
          const turn = `turn-${++sent}`;
          news({
            kind: "user",
            id: request.id,
            at: 1,
            text: request.text,
            delivery: { state: "accepted", turn },
          });
          if (sent === 1)
            news(
              { kind: "start", id: "start-1", at: 1, turn, engine: "claude" },
              { kind: "agent", id: "answer", at: 1, turn, text: "ready", engine: "claude" },
              { kind: "turn", id: turn, at: 1, engine: "claude", outcome: "completed" },
            );
          else {
            secondTurn = turn;
            Deferred.doneUnsafe(secondReached, Exit.void);
          }
        }
        if (request.op === "stop") {
          stopped = true;
          news({ kind: "turn", id: secondTurn, at: 1, engine: "claude", outcome: "cancelled" });
        }
        probe.receive({ type: "quark-agent-done", id: message.id, reply: { ok: true } });
      }),
    );
    const running = yield* Effect.promise(() => probe.run(engine, stop)).pipe(Effect.forkScoped);
    if (!stop) {
      yield* Fiber.join(running);
      expect(sent).toBe(1);
      expect(stopped).toBe(false);
      return;
    }
    yield* Deferred.await(secondReached);
    yield* Effect.yieldNow;
    expect(stopped).toBe(false);
    news({ kind: "start", id: "start-2", at: 1, turn: secondTurn, engine: "claude" });
    yield* Fiber.join(running);
    expect(stopped).toBe(true);
    expect(sent).toBe(2);
  }),
);

it.effect("Codex generation leaves the model unspecified", () =>
  Effect.gen(function* () {
    const installed = {
      program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
      get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
      install: { state: "installed", version: "1" },
      signIn: { state: "idle" },
    } as const;
    let chosen: string | undefined = "unexpected";
    let selected: string | undefined;
    const probe = new LiveTurn((message) => {
      if (message.type === "choose") {
        selected = message.engine;
        probe.receive({
          type: "quark-agent-done",
          id: message.id,
          reply: { ok: true, value: "applied" },
        });
      }
      if (message.type === "engine-options")
        probe.receive({
          type: "quark-agent-done",
          id: message.id,
          reply: { ok: true, value: { options: [] } },
        });
      if (message.type === "generate")
        probe.receive({
          type: "quark-agent-done",
          id: message.id,
          reply: { ok: true, value: { title: "Login redirect" } },
        });
    });
    probe.receive({
      type: "view",
      view: {
        session: null,
        engines: {
          claude: installed,
          codex: installed,
          opencode: installed,
          pi: installed,
          antigravity: installed,
        },
      },
    });
    yield* Effect.promise(() =>
      probe.generate("codex", async (model) => {
        chosen = model;
      }),
    );
    expect(chosen).toBeUndefined();
    expect(selected).toBe("codex");
  }),
);
