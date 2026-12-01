import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { expect } from "vitest";
import { loadSession, saveSession } from "../src/home/agent-sessions.ts";
import { agentFiles } from "../src/home/quark-agents.ts";
import { wholeFiles } from "./home.ts";
import { code, owner, setup } from "./quark-session-harness.ts";

it.effect(
  "starting choices seed a new session once and never overwrite its saved choices on reopen",
  () =>
    Effect.gen(function* () {
      const { home, sessions, descriptor } = yield* setup();
      const agent = owner("initial-choices");
      yield* sessions.get(agent, { ...descriptor, choices: { model: "sonnet" } }, "t");
      const path = agentFiles(home, agent.installation, agent.key).session("claude");
      expect((yield* loadSession(path)).choices).toEqual({ model: "sonnet" });
      yield* saveSession(path, { origin: { kind: "fresh" }, choices: { model: "opus" } });
      yield* sessions.get(
        agent,
        { ...descriptor, name: "Renamed", choices: { model: "other" } },
        "t",
      );
      expect((yield* loadSession(path)).choices).toEqual({ model: "opus" });
      yield* sessions.closeInstallation(agent.installation);
      yield* sessions.get(agent, { ...descriptor, choices: { model: "other" } }, "t");
      expect((yield* loadSession(path)).choices).toEqual({ model: "opus" });
      expect((yield* sessions.list(agent.installation))[0]?.descriptor.choices).toEqual({
        model: "sonnet",
      });
      yield* sessions.closeInstallation(agent.installation);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "an agent made read-only starts in its engine's read-only mode, which then is the person's",
  () =>
    Effect.gen(function* () {
      const { home, sessions, descriptor } = yield* setup();
      const reviewer = owner("reviewer");
      const builder = owner("builder");
      yield* sessions.get(reviewer, { ...descriptor, access: "read" }, "t");
      yield* sessions.get(builder, descriptor, "t");
      const path = agentFiles(home, reviewer.installation, reviewer.key).session("claude");
      expect((yield* loadSession(path)).mode).toBe("plan");
      expect(
        (yield* loadSession(agentFiles(home, builder.installation, builder.key).session("claude")))
          .mode,
      ).toBe(undefined);
      // The person changes it; asking again, read-only or not, changes nothing.
      yield* saveSession(path, { origin: { kind: "fresh" }, choices: {}, mode: "default" });
      yield* sessions.closeInstallation(reviewer.installation);
      yield* sessions.get(reviewer, { ...descriptor, access: "read" }, "t");
      yield* sessions.get(reviewer, descriptor, "t");
      expect((yield* loadSession(path)).mode).toBe("default");
      expect(
        (yield* sessions.list(reviewer.installation)).find((agent) => agent.key === "reviewer"),
      ).toMatchObject({ descriptor: { access: "read" } });
      yield* sessions.closeInstallation(reviewer.installation);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a choice for an agent recorded but not open is saved for its next connection, without opening it",
  () =>
    Effect.gen(function* () {
      const { home, sessions, made, descriptor } = yield* setup();
      const agent = owner("closed-choice");
      yield* sessions.get(agent, { ...descriptor, choices: { model: "sonnet" } }, "t");
      yield* sessions.closeInstallation(agent.installation);
      const before = made.length;
      yield* sessions.setOption(agent, "model", "opus");
      expect(made.length).toBe(before);
      const path = agentFiles(home, agent.installation, agent.key).session("claude");
      expect((yield* loadSession(path)).choices).toEqual({ model: "opus" });
      // One not offered is refused, and nothing is saved.
      expect(yield* code(() => sessions.setOption(agent, "model", "gpt"))).toBe(
        "AGENT_OPTION_UNAVAILABLE",
      );
      expect((yield* loadSession(path)).choices).toEqual({ model: "opus" });
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "an agent's mode is no choice its quark makes: one at rest keeps its mode and choices when one is asked for by name",
  () =>
    Effect.gen(function* () {
      const { home, sessions, descriptor } = yield* setup();
      const agent = owner("resting-mode");
      yield* sessions.get(agent, { ...descriptor, access: "read" }, "t");
      yield* sessions.closeInstallation(agent.installation);
      const path = agentFiles(home, agent.installation, agent.key).session("claude");
      const before = yield* loadSession(path);
      for (const option of ["mode", "permissionMode"])
        expect(yield* code(() => sessions.setOption(agent, option, "bypassPermissions"))).toBe(
          "AGENT_OPTION_UNAVAILABLE",
        );
      expect(yield* loadSession(path)).toEqual(before);
      expect(before.mode).toBe("plan");
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a choice made while its agent is being opened reaches it, and one for an agent deleted first brings none back",
  () =>
    Effect.gen(function* () {
      const { sessions, made, descriptor } = yield* setup();
      const agent = owner("opening-choice");
      const opening = sessions.get(agent, descriptor, "t");
      const choosing = sessions.setOption(agent, "model", "opus");
      yield* Effect.all([opening, choosing], { concurrency: "unbounded" });
      // Ordered after the opening, it went to the agent as made.
      expect(made).toHaveLength(1);
      expect(made[0]?.chosen).toEqual([["model", "opus"]]);
      const gone = owner("deleted-choice");
      yield* sessions.get(gone, descriptor, "t");
      const deleting = sessions.delete(gone);
      const late = code(() => sessions.setOption(gone, "model", "opus"));
      const [, refusal] = yield* Effect.all([deleting, late], { concurrency: "unbounded" });
      expect(refusal).toBe("AGENT_NOT_FOUND");
      expect((yield* sessions.list(gone.installation)).map((each) => each.key)).not.toContain(
        gone.key,
      );
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a new agent whose quark gives no choices starts on the person's last model for its engine; choices its quark gives stand",
  () =>
    Effect.gen(function* () {
      const { home, sessions, descriptor } = yield* setup();
      yield* Effect.promise(() =>
        writeFile(
          join(home, "agent-preferences.json"),
          JSON.stringify({ agentChoices: [{ engine: "claude", choices: { model: "opus" } }] }),
        ),
      );
      const bare = descriptor;
      const choicesOf = (key: string, engine: "claude" | "codex", installation: string) =>
        Effect.map(
          loadSession(agentFiles(home, installation, key).session(engine)),
          (session) => session.choices,
        );
      // None given: the person's last pick for the engine.
      const chat = owner("new-chat");
      yield* sessions.get(chat, bare, "t");
      expect(yield* choicesOf(chat.key, "claude", chat.installation)).toEqual({ model: "opus" });
      // An empty set is none given too.
      const empty = owner("empty-choices");
      yield* sessions.get(empty, { ...bare, choices: {} }, "t");
      expect(yield* choicesOf(empty.key, "claude", empty.installation)).toEqual({ model: "opus" });
      // Given: they stand, as for each of several a quark starts together on other models.
      const picked = owner("picked");
      yield* sessions.get(picked, { ...bare, choices: { model: "sonnet" } }, "t");
      expect(yield* choicesOf(picked.key, "claude", picked.installation)).toEqual({
        model: "sonnet",
      });
      // No pick for that engine and none given: the engine's own.
      const other = owner("other-engine");
      yield* sessions.get(other, { ...bare, engine: "codex" }, "t");
      expect(yield* choicesOf(other.key, "codex", other.installation)).toEqual({});
      yield* sessions.closeInstallation(chat.installation);
    }).pipe(Effect.provide(wholeFiles)),
);
