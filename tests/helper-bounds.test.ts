import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { MODES as CLAUDE_MODES } from "../src/agent/drivers/claude-sdk.ts";
import { MODES as CODEX_MODES } from "../src/agent/drivers/codex-config.ts";
import { boundOf } from "../src/agent/subagents.ts";
import { sessionHarness } from "./session-harness.ts";
import { catalogue, gate } from "./session-scenarios.ts";

it.effect("a stricter choice during the parent's turn bounds its helpers immediately", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness(
      { catalogue: { ...catalogue, modes: CODEX_MODES } },
      { deps: { engine: "codex" } },
    );
    yield* h.session.send({ text: "Review" });
    const c = yield* h.opened;
    yield* Queue.take(c.prompts);
    yield* h.session.setMode("read-only");
    expect(yield* h.session.helperBound()).toBe("read-only");
  }),
);
it.effect("helpers use the person's carried mode and fail closed if it cannot be read", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness(
      { catalogue: { ...catalogue, modes: CODEX_MODES } },
      { saved: { mode: "agent" }, deps: { engine: "codex" } },
    );
    yield* h.session.open();
    expect(yield* h.session.helperBound()).toBe("agent");
    h.disk.unreadableSession = true;
    expect(yield* h.session.helperBound()).toBe("plan");
    expect(
      boundOf(
        { engine: "codex", modes: CODEX_MODES.map((m) => m.id), mode: undefined },
        { engine: "claude", modes: CLAUDE_MODES.map((m) => m.id) },
      ),
    ).toBe("plan");
  }),
);
it.effect.each([
  { current: "default", pending: "acceptEdits", expected: "plan" },
  { current: "acceptEdits", pending: "default", expected: "plan" },
  { current: "auto", pending: "acceptEdits", expected: "plan" },
  { current: "acceptEdits", pending: "auto", expected: "plan" },
  { current: "bypassPermissions", pending: "acceptEdits", expected: "read-only" },
  { current: "acceptEdits", pending: "bypassPermissions", expected: "read-only" },
  { current: "plan", pending: "acceptEdits", expected: "plan" },
  { current: "acceptEdits", pending: "plan", expected: "plan" },
])(
  "a Codex helper stays within live $current and pending $pending: $expected",
  ({ current, pending, expected }) =>
    Effect.gen(function* () {
      const setting = yield* gate;
      const h = yield* sessionHarness(
        {
          catalogue: { ...catalogue, modes: [...CLAUDE_MODES] },
          session: () => Effect.succeed({ setMode: () => setting.hold }),
        },
        { saved: { mode: current }, deps: { engine: "claude" } },
      );
      yield* h.session.send({ text: "Review" });
      const c = yield* h.opened;
      yield* Queue.take(c.prompts);
      const choice = yield* Effect.forkScoped(h.session.setMode(pending));
      yield* setting.entered;
      expect(
        boundOf(
          {
            engine: "claude",
            modes: CLAUDE_MODES.map((m) => m.id),
            mode: yield* h.session.helperBound(),
          },
          { engine: "codex", modes: CODEX_MODES.map((m) => m.id) },
        ),
      ).toBe(expected);
      yield* setting.release;
      yield* Fiber.join(choice);
    }),
);
it.effect("a live Plan bound beats a saved mode that accepts edits", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness(
      { catalogue: { ...catalogue, modes: [...CLAUDE_MODES] } },
      { saved: { mode: "acceptEdits" } },
    );
    yield* h.session.send({ text: "Plan" });
    const c = yield* h.opened;
    yield* Queue.take(c.prompts);
    yield* c.emit({ kind: "mode", mode: "plan" });
    yield* h.whenView((v) => v.mode?.current === "plan");
    expect(yield* h.session.helperBound()).toBe("plan");
  }),
);
