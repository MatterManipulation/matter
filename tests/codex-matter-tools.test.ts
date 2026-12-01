import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { opened } from "./codex-test-session.ts";

const startup = (name: string, status: string, threadId: string | null = "thread") => ({
  method: "mcpServer/startupStatus/updated",
  params: { name, status, threadId, error: null, failureReason: null },
});

it.effect(
  "Codex's startup of its matter server is Matter's tools' state; another server's, another thread's and a status Matter doesn't know change nothing",
  () =>
    Effect.gen(function* () {
      const side = yield* opened();
      const tools = side.session.matterTools;
      if (!tools) throw new Error("no Matter's tools");
      expect(tools.reconnect).toBeUndefined();
      // Nothing said yet.
      expect(yield* tools.read).toBeUndefined();
      /** Says `told`, then reads Matter's tools once the session heard news of them. */
      const after = (...told: ReturnType<typeof startup>[]) =>
        Effect.gen(function* () {
          for (const each of told) yield* side.say(each);
          yield* side.event("matter-tools");
          return yield* tools.read;
        });
      expect(yield* after(startup("matter", "starting"))).toBe("connecting");
      expect(
        yield* after(
          startup("weather", "failed"),
          startup("matter", "ready", "other-thread"),
          startup("matter", "toString"),
          startup("matter", "failed"),
        ),
      ).toBe("lost");
      expect(yield* after(startup("matter", "ready", null))).toBe("connected");
    }),
);

it.effect("a side question's Codex says nothing of a matter server of the person's", () =>
  Effect.gen(function* () {
    const side = yield* opened({ endpoint: undefined });
    expect(side.session.matterTools).toBeUndefined();
    yield* side.say(startup("matter", "failed"));
    yield* side.prompt();
    // Every event until its turn started, in order.
    const kinds: string[] = [];
    while (kinds.at(-1) !== "turn-started") kinds.push((yield* Queue.take(side.events)).kind);
    expect(kinds).not.toContain("matter-tools");
  }),
);

it.effect(
  "Matter's tools moved: a thread that ran a turn is let go of, unloaded and taken up again as it was opened; one not on disk yet, or running a turn, waits",
  () =>
    Effect.gen(function* () {
      const side = yield* opened();
      const relist = side.session.relist;
      if (!relist) throw new Error("no relist");
      // Nothing of a new thread is on disk before its first turn.
      expect(yield* relist).toBe(false);
      yield* side.prompt();
      // Never under a running turn.
      expect(yield* relist).toBe(false);
      yield* side.completed();
      yield* side.event("turn-ended");
      const relisting = yield* Effect.forkScoped(relist);
      const unsubscribe = yield* side.request("thread/unsubscribe");
      expect(unsubscribe.params).toEqual({ threadId: "thread" });
      yield* side.answer(unsubscribe.id, { status: "unsubscribed" });
      yield* side.say({ method: "thread/closed", params: { threadId: "thread" } });
      const resume = yield* side.request("thread/resume");
      const start = side.written.find((line) => line.method === "thread/start");
      const { dynamicTools: _tools, ...opened_ } = start?.params ?? {};
      expect(resume.params).toEqual({ ...opened_, threadId: "thread", excludeTurns: true });
      expect(resume.params.config).toMatchObject({
        mcp_servers: { matter: { url: "http://localhost/mcp" } },
        thread_unload_delay_secs: 0,
      });
      yield* side.answer(resume.id, {
        thread: { id: "thread" },
        model: "gpt-6-luna",
        reasoningEffort: "low",
        serviceTier: null,
      });
      expect(yield* Fiber.join(relisting)).toBe(true);
    }),
);

it.effect("a thread Codex lost as it was taken up again ends its app server, saying why", () =>
  Effect.gen(function* () {
    // Taken up as it opens, which puts it on disk; lost the second time.
    let resumes = 0;
    const side = yield* opened(
      { resume: "thread" },
      {
        "thread/resume": () => {
          resumes += 1;
          if (resumes > 1) throw new Error("no rollout found");
          return {
            thread: { id: "thread" },
            model: "gpt-6-luna",
            reasoningEffort: "low",
            serviceTier: null,
          };
        },
      },
    );
    const relist = side.session.relist;
    if (!relist) throw new Error("no relist");
    const relisting = yield* Effect.forkScoped(Effect.exit(relist));
    yield* side.answer((yield* side.request("thread/unsubscribe")).id, { status: "unsubscribed" });
    yield* side.say({ method: "thread/closed", params: { threadId: "thread" } });
    expect(Exit.isFailure(yield* Fiber.join(relisting))).toBe(true);
    const ended = yield* Effect.flip(Queue.take(side.events).pipe(Effect.forever));
    expect(ended.detail?.report).toContain("no rollout found");
  }),
);

it.effect("a side question's Codex lists nothing again: it has none of Matter's tools", () =>
  Effect.gen(function* () {
    const side = yield* opened({ endpoint: undefined });
    yield* side.prompt();
    yield* side.completed();
    yield* side.event("turn-ended");
    expect(yield* side.session.relist ?? Effect.succeed(false)).toBe(false);
    expect(side.written.some((line) => line.method === "thread/unsubscribe")).toBe(false);
  }),
);
