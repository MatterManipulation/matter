import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect } from "vitest";
import type { ConversationItem, UnderCall } from "../src/agent/protocol.ts";
import { loadDescriptor, loadRecord } from "../src/home/quark-agents.ts";
import type { QuarkConversation } from "../src/sdk/conversations.ts";
import { CONTINUE_TEXT, continueId } from "../src/sdk/cut-off.ts";
import { wholeFiles } from "./home.ts";
import type { FakeSession } from "./quark-session-fake.ts";
import { code, owner, quark, setup } from "./quark-session-harness.ts";

describe("quark agents' sessions", () => {
  it.effect(
    "answering a question stays in the installation and key, refusing a removed agent",
    () =>
      Effect.gen(function* () {
        const { sessions, made, descriptor } = yield* setup();
        yield* sessions.get(owner("worker"), descriptor, "t");
        yield* sessions.get(owner("worker", "inst-b"), descriptor, "t");
        const by = { kind: "outside", name: "Code reviewer" } as const;
        yield* sessions.answerQuestion(owner("worker"), "q1", { target: "Linux" }, by);
        expect(made.map((session) => session.answeredQuestions)).toEqual([
          [["q1", { target: "Linux" }, by]],
          [],
        ]);
        yield* sessions.delete(owner("worker"));
        expect(yield* code(sessions.answerQuestion(owner("worker"), "q1", {}, by))).toBe(
          "AGENT_NOT_OPEN",
        );
        expect(made[1]?.answeredQuestions).toEqual([]);
      }).pipe(Effect.provide(wholeFiles)),
  );
  it.effect(
    "connects the agents waiting on an engine as it becomes ready, and leaves those at rest",
    () =>
      Effect.gen(function* () {
        const { sessions, made, descriptor } = yield* setup();
        yield* sessions.get(owner("c1-builder"), descriptor, "t");
        yield* sessions.get(owner("c1-checker"), { ...descriptor, engine: "codex" }, "t");
        yield* sessions.get(owner("c1-reader"), descriptor, "t");
        const [claude, codex, resting] = made;
        if (!claude || !codex || !resting) throw new Error("Three agents");
        // Two wait for their engines; the third was opened only to be read.
        claude.current = { ...claude.current, connection: { state: "needsSetup" } };
        codex.current = { ...codex.current, connection: { state: "needsSignIn" } };
        const opened = [claude.opened, codex.opened];
        yield* sessions.onEngine("claude", (session) => session.open());
        expect([claude.opened - (opened[0] ?? 0), codex.opened - (opened[1] ?? 0)]).toEqual([1, 0]);
        expect(resting.opened).toBe(0);
        yield* sessions.onEngine("codex", (session) => session.restart("Signed in"));
        expect([claude.restarted, codex.restarted]).toEqual([[], ["Signed in"]]);
      }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect(
    "records a new agent under its installation and key, and opens it once however often asked",
    () =>
      Effect.gen(function* () {
        const { home, sessions, made, descriptor } = yield* setup();
        const [first, second] = yield* Effect.all(
          [
            sessions.get(owner("c1-builder"), descriptor, "t"),
            sessions.get(owner("c1-builder"), descriptor, "t"),
          ],
          { concurrency: "unbounded" },
        );
        expect(made).toHaveLength(1);
        expect(first.seq).toBe(second.seq);
        expect(yield* loadDescriptor(home, "inst-a", "c1-builder")).toEqual(descriptor);
        expect(yield* sessions.list("inst-b")).toEqual([]);
      }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect("each life's session is made as the parent of the helpers it starts", () =>
    Effect.gen(function* () {
      const { home, sessions, descriptor, parents } = yield* setup();
      yield* sessions.get(owner("c1-builder"), descriptor, "t");
      const record = (yield* loadRecord(home, "inst-a", "c1-builder"))?.id;
      expect(parents).toEqual([
        { kind: "quark", installation: "inst-a", key: "c1-builder", record },
      ]);
    }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect(
    "gives a record an ID of its own, kept while it lasts and new for an agent made again under its key",
    () =>
      Effect.gen(function* () {
        const { home, sessions, descriptor } = yield* setup();
        yield* sessions.get(owner("c1-builder"), descriptor, "t");
        const first = (yield* loadRecord(home, "inst-a", "c1-builder"))?.id;
        expect(first).toMatch(/^[0-9a-f]{32}$/);
        // Renamed, it is the same record.
        yield* sessions.get(owner("c1-builder"), { ...descriptor, name: "Builder two" }, "t");
        expect((yield* loadRecord(home, "inst-a", "c1-builder"))?.id).toBe(first);
        // Deleted and made again under the same key, it is another.
        yield* sessions.delete(owner("c1-builder"));
        yield* sessions.get(owner("c1-builder"), descriptor, "t");
        const again = (yield* loadRecord(home, "inst-a", "c1-builder"))?.id;
        expect(again).toMatch(/^[0-9a-f]{32}$/);
        expect(again).not.toBe(first);
      }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect(
    "refuses another folder for an agent already recorded, and a folder that isn't one",
    () =>
      Effect.gen(function* () {
        const { sessions, descriptor, home } = yield* setup();
        yield* sessions.get(owner("c1-builder"), descriptor, "t");
        const elsewhere = join(home, "elsewhere");
        yield* Effect.promise(() => mkdir(elsewhere));
        expect(
          yield* code(sessions.get(owner("c1-builder"), { ...descriptor, folder: elsewhere }, "t")),
        ).toBe("AGENT_DESCRIPTOR_CHANGED");
        expect(
          yield* code(
            sessions.get(owner("c2"), { ...descriptor, folder: join(home, "absent") }, "t"),
          ),
        ).toBe("AGENT_FOLDER_MISSING");
        expect(yield* code(sessions.get(owner("../escape"), descriptor, "t"))).toBe(
          "AGENT_KEY_INVALID",
        );
      }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect(
    "keeps an agent's engine and folder across a stop: another engine asked for starts nothing new",
    () =>
      Effect.gen(function* () {
        const { home, sessions, descriptor } = yield* setup();
        yield* sessions.get(owner("c1-builder"), descriptor, "t");
        yield* sessions.closeInstallation("inst-a");
        const again = yield* sessions.get(
          owner("c1-builder"),
          { ...descriptor, engine: "codex" },
          "t",
        );
        // Its descriptor's engine is where it started; only a switch moves it.
        expect(again.view.engine).toBe("claude");
        expect((yield* loadDescriptor(home, "inst-a", "c1-builder"))?.engine).toBe("claude");
        yield* sessions.closeInstallation("inst-a");
        const elsewhere = join(home, "elsewhere");
        yield* Effect.promise(() => mkdir(elsewhere));
        expect(
          yield* code(sessions.get(owner("c1-builder"), { ...descriptor, folder: elsewhere }, "t")),
        ).toBe("AGENT_DESCRIPTOR_CHANGED");
      }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect(
    "opens an agent named without an engine on its own, recorded or open, with none chosen in Matter; only a new one takes Matter's",
    () =>
      Effect.gen(function* () {
        const matter: { engine?: "claude" | "codex" } = {};
        const { sessions, descriptor } = yield* setup({ matterEngine: () => matter.engine });
        const { engine: _engine, ...unnamed } = descriptor;
        yield* sessions.get(owner("c1-thread"), { ...descriptor, engine: "codex" }, "t");
        // Its quark opens it again to send its first message, naming no engine.
        expect((yield* sessions.get(owner("c1-thread"), unnamed, "t")).view.engine).toBe("codex");
        yield* sessions.closeInstallation("inst-a");
        expect((yield* sessions.get(owner("c1-thread"), unnamed, "t")).view.engine).toBe("codex");
        // A new one has no engine of its own to start on until Matter's agent has one.
        expect(yield* code(sessions.get(owner("c1-new"), unnamed, "t"))).toBe("AGENT_NO_ENGINE");
        matter.engine = "codex";
        expect((yield* sessions.get(owner("c1-new"), unnamed, "t")).view.engine).toBe("codex");
      }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect(
    "gets a recorded agent without its descriptor, its folder gone or not, and refuses one never recorded",
    () =>
      Effect.gen(function* () {
        const { sessions, descriptor, home } = yield* setup();
        expect(yield* code(sessions.get(owner("c1-builder"), undefined, "t"))).toBe(
          "AGENT_NOT_FOUND",
        );
        const folder = join(home, "removed-later");
        yield* Effect.promise(() => mkdir(folder));
        yield* sessions.get(owner("c1-builder"), { ...descriptor, folder }, "t");
        yield* sessions.closeInstallation("inst-a");
        // The person removed its folder: it is still got, and deleted, without one.
        yield* Effect.promise(() => rm(folder, { recursive: true }));
        expect(yield* code(sessions.get(owner("c1-builder"), undefined, "t"))).toBe("none");
        yield* sessions.delete(owner("c1-builder"));
        expect(yield* code(sessions.get(owner("c1-builder"), undefined, "t"))).toBe(
          "AGENT_NOT_FOUND",
        );
      }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect(
    "resolves a send once the journal keeps it, and refuses with the journal's code when it can't",
    () =>
      Effect.gen(function* () {
        const { sessions, made, descriptor } = yield* setup();
        yield* sessions.get(owner("c1-builder"), descriptor, "t");
        yield* sessions.send(owner("c1-builder"), {
          id: "m1",
          text: "Hello",
          from: { kind: "person" },
        });
        expect(made[0]?.sent).toEqual([{ id: "m1", text: "Hello" }]);
        if (made[0]) made[0].refuse = "too big";
        expect(
          yield* code(
            sessions.send(owner("c1-builder"), {
              id: "m2",
              text: "Hi",
              from: { kind: "person" },
            }),
          ),
        ).toBe("TRANSCRIPT_RECORD_INVALID");
      }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect("sends the person's attachments with their words, and no one else's", () =>
    Effect.gen(function* () {
      const { sessions, made, descriptor } = yield* setup();
      yield* sessions.get(owner("c1-builder"), descriptor, "t");
      const attachment = {
        id: "6f1c4c8e-6a1b-4b0e-9a55-1d4f8a3e2b10",
        name: "sketch.png",
        kind: "image" as const,
        type: "image/png",
        size: 4,
      };
      yield* sessions.send(owner("c1-builder"), {
        id: "m1",
        text: "Like this",
        from: { kind: "person" },
        attachments: [attachment],
      });
      expect(made[0]?.sent).toEqual([{ id: "m1", text: "Like this", attachments: [attachment] }]);
    }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect("sends the gluons the person adds as theirs, not folded into their words", () =>
    Effect.gen(function* () {
      const { sessions, made, descriptor } = yield* setup();
      yield* sessions.get(owner("c1-builder"), descriptor, "t");
      const board = {
        quark: { id: "board", installation: "inst-b", title: "Board" },
        kind: "card",
        id: "c-1",
        title: "Launch",
      };
      yield* sessions.send(owner("c1-builder"), {
        id: "m1",
        text: "This one",
        from: { kind: "person" },
        gluons: [board],
      });
      expect(made[0]?.sent).toEqual([{ id: "m1", text: "This one", gluons: [board] }]);
    }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect(
    "sends another agent's words the quark passes on and the quark's own as theirs, never as the person's",
    () =>
      Effect.gen(function* () {
        const { sessions, made, descriptor } = yield* setup();
        yield* sessions.get(owner("c1-builder"), descriptor, "t");
        const writer = { kind: "quark", quark: "Code", name: "Reviewer" } as const;
        yield* sessions.send(owner("c1-builder"), {
          id: "m1",
          text: "Try it",
          from: { kind: "quark", writer },
        });
        yield* sessions.send(owner("c1-builder"), {
          id: "m2",
          text: "Context changed",
          from: { kind: "quark" },
        });
        expect(made[0]?.sent).toEqual([]);
        expect(made[0]?.fromMatterSent).toEqual([
          { kind: "matter", id: "m1", text: "Try it", quark, writer },
          { kind: "matter", id: "m2", text: "Context changed", quark },
        ]);
      }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect("refuses work and choices for an agent that isn't open", () =>
    Effect.gen(function* () {
      const { sessions } = yield* setup();
      expect(
        yield* code(
          sessions.send(owner("nobody"), { id: "m", text: "x", from: { kind: "person" } }),
        ),
      ).toBe("AGENT_NOT_OPEN");
      // A choice for a key never recorded makes no agent.
      expect(yield* code(() => sessions.setOption(owner("nobody"), "model", "opus"))).toBe(
        "AGENT_NOT_FOUND",
      );
      expect(yield* sessions.list("inst-a")).toEqual([]);
    }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect("numbers its news in order, after the snapshot it gave", () =>
    Effect.gen(function* () {
      const { sessions, changes, descriptor } = yield* setup();
      const snapshot = yield* sessions.get(owner("c1-builder"), descriptor, "t");
      yield* sessions.send(owner("c1-builder"), {
        id: "m1",
        text: "One",
        from: { kind: "person" },
      });
      yield* sessions.send(owner("c1-builder"), {
        id: "m2",
        text: "Two",
        from: { kind: "person" },
      });
      expect(changes.flatMap((change) => change.entries ?? []).length).toBe(2);
      const seqs = changes.map((change) => change.seq);
      expect(seqs.every((seq) => seq > snapshot.seq)).toBe(true);
      expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
    }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect(
    "closes only the stopped installation's agents, saying their quark stopped, and keeps their records",
    () =>
      Effect.gen(function* () {
        const { sessions, made, descriptor } = yield* setup();
        yield* sessions.get(owner("a1", "inst-a"), descriptor, "t");
        yield* sessions.get(owner("b1", "inst-b"), descriptor, "t");
        yield* sessions.closeInstallation("inst-a");
        expect(made.map((session) => session.closed)).toEqual(["Projects stopped", undefined]);
        expect((yield* sessions.list("inst-a")).map((agent) => agent.key)).toEqual(["a1"]);
        expect(
          yield* code(
            sessions.send(owner("a1", "inst-a"), {
              id: "m",
              text: "x",
              from: { kind: "person" },
            }),
          ),
        ).toBe("AGENT_NOT_OPEN");
      }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect(
    "as Matter quits, closes the stopped installation's agents as cut off by the quit, to carry on at the next start",
    () =>
      Effect.gen(function* () {
        const { sessions, made, descriptor } = yield* setup();
        yield* sessions.get(owner("a1", "inst-a"), descriptor, "t");
        yield* sessions.get(owner("b1", "inst-b"), descriptor, "t");
        yield* sessions.closeInstallation("inst-a", true);
        expect(made.map((session) => [session.closed, session.closedCutOff])).toEqual([
          ["Matter quit", true],
          [undefined, undefined],
        ]);
        // A quark stopped for any other reason says so, and nothing carries on.
        yield* sessions.closeInstallation("inst-b");
        expect(made.map((session) => [session.closed, session.closedCutOff])[1]).toEqual([
          "Projects stopped",
          false,
        ]);
      }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect("deletes the records of an installation that is gone, and of an agent deleted", () =>
    Effect.gen(function* () {
      const { sessions, descriptor } = yield* setup();
      yield* sessions.get(owner("a1", "inst-a"), descriptor, "t");
      yield* sessions.get(owner("a2", "inst-a"), descriptor, "t");
      yield* sessions.get(owner("b1", "inst-b"), descriptor, "t");
      yield* sessions.delete(owner("a2", "inst-a"));
      expect((yield* sessions.list("inst-a")).map((agent) => agent.key)).toEqual(["a1"]);
      yield* sessions.collect((installation) => installation === "inst-a");
      expect(yield* sessions.list("inst-b")).toEqual([]);
      expect((yield* sessions.list("inst-a")).map((agent) => agent.key)).toEqual(["a1"]);
    }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect("tells main when Matter's own message is written in an agent's journal", () =>
    Effect.gen(function* () {
      const { sessions, reported, descriptor } = yield* setup();
      yield* sessions.get(owner("c1-builder"), descriptor, "t");
      yield* sessions.report(owner("c1-builder"), { id: "matter:task-1", text: "Task ended" });
      expect(reported).toEqual(["matter:task-1"]);
    }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect("writes a quark's message only into the life of the agent its address named", () =>
    Effect.gen(function* () {
      const { home, sessions, reported, descriptor, made } = yield* setup();
      yield* sessions.get(owner("c1-builder"), descriptor, "t");
      const record = (yield* loadRecord(home, "inst-a", "c1-builder"))?.id;
      yield* sessions.report(owner("c1-builder"), {
        id: "q:old",
        text: "For a life before",
        record: "0".repeat(32),
      });
      yield* sessions.report(owner("c1-builder"), { id: "q:now", text: "For this one", record });
      expect(made[0]?.fromMatterSent.map((message) => message.id)).toEqual(["q:now"]);
      // The one meant for another life is dropped, and main told so, so it isn't sent again.
      expect(reported).toEqual(["q:old", "q:now"]);
    }).pipe(Effect.provide(wholeFiles)),
  );

  describe("what main addresses to a conversation", () => {
    const shown: UnderCall = {
      id: "t1",
      call: { engine: "claude", call: "toolu_t1" },
      owner: { id: "graph", title: "Graph" },
      tool: "matter_graph_chart",
      turn: null,
      shows: {
        card: {
          quark: { id: "graph", title: "Graph" },
          view: "chart",
          revision: "r1",
          caller: { kind: "own-agent", key: "c1-builder" },
          call: "call-t1",
        },
      },
    };
    /** What each takes, and how many of it a session was given. */
    const items: [string, ConversationItem, (session: FakeSession) => number][] = [
      [
        "what shows under a call",
        { kind: "under-call", shown },
        (session) => session.underCalls.length,
      ],
      [
        "a page",
        { kind: "page", page: { html: "<p>Chart</p>", height: 240 } },
        (session) => session.pages.length,
      ],
      [
        "a schedule's run",
        {
          kind: "schedule-run",
          run: { text: "Check", schedule: { id: "s-1", occurrence: "s-1@1" } },
        },
        (session) => session.scheduledSent.length,
      ],
      [
        "an app's request",
        { kind: "app", request: { op: "document", call: "call-1" } },
        (session) => session.appAsked.length,
      ],
      [
        "the person's act",
        { kind: "act", act: { op: "set-mode", mode: "plan" } },
        (session) => session.acts.length,
      ],
      [
        "the window's message",
        { kind: "window", request: { op: "send", id: "m1", text: "Go" } },
        (session) => session.sent.length,
      ],
      [
        "the window's stop",
        { kind: "window", request: { op: "stop" } },
        (session) => session.stopped,
      ],
      [
        "the window's retry",
        { kind: "window", request: { op: "retry" } },
        (session) => session.retried,
      ],
      [
        "the window's choice",
        { kind: "window", request: { op: "set-option", option: "model", value: "opus" } },
        (session) => session.chosen.length,
      ],
      [
        "the window's engine switch",
        { kind: "window", request: { op: "switch-engine", engine: "codex" } },
        (session) => (session.left ? 1 : 0),
      ],
      [
        "the window's Reconnect",
        { kind: "window", request: { op: "reconnect" } },
        (session) => session.restarted.length,
      ],
    ];
    for (const [what, item, taken] of items)
      it.effect(
        `${what} reaches the life of the agent it names alone, never one made again under its key`,
        () =>
          Effect.gen(function* () {
            const { home, sessions, made, descriptor } = yield* setup();
            const life = (key: string, installation = "inst-a") =>
              Effect.gen(function* () {
                yield* sessions.get(owner(key, installation), descriptor, "t");
                const record = (yield* loadRecord(home, installation, key))?.id ?? "";
                return { kind: "quark", installation, key, record } satisfies QuarkConversation;
              });
            const builder = yield* life("c1-builder");
            yield* life("c1-builder", "inst-b");
            yield* sessions.deliver(builder, item);
            // The other installation's agent under the same key takes nothing.
            expect(made.slice(0, 2).map(taken)).toEqual([1, 0]);
            expect(yield* code(sessions.deliver({ ...builder, key: "c1-reader" }, item))).toBe(
              "AGENT_NOT_OPEN",
            );
            // Deleted and made again under its key: what was meant for the one before never reaches it.
            yield* sessions.delete(owner("c1-builder"));
            yield* life("c1-builder");
            expect(yield* code(sessions.deliver(builder, item))).toBe("AGENT_GONE");
            expect(made.at(-1) && taken(made.at(-1) as FakeSession)).toBe(0);
          }).pipe(Effect.provide(wholeFiles)),
      );

    it.effect("reaches its session as main sent it, and what the session answers comes back", () =>
      Effect.gen(function* () {
        const { home, sessions, made, descriptor } = yield* setup();
        yield* sessions.get(owner("c1-builder"), descriptor, "t");
        const record = (yield* loadRecord(home, "inst-a", "c1-builder"))?.id;
        const to: QuarkConversation = {
          kind: "quark",
          installation: "inst-a",
          key: "c1-builder",
          record: record ?? "",
        };
        const page = { html: "<p>Chart</p>", height: 240 };
        const run = { text: "Check", schedule: { id: "s-1", occurrence: "s-1@1" } };
        const report = { id: "r-1", text: "The deploy finished." };
        yield* sessions.deliver(to, { kind: "under-call", shown });
        yield* sessions.deliver(to, { kind: "page", page });
        yield* sessions.deliver(to, { kind: "schedule-run", run });
        yield* sessions.deliver(to, { kind: "report", report });
        yield* sessions.deliver(to, {
          kind: "act",
          act: { op: "continue-cut-off", turn: "turn-0" },
        });
        yield* sessions.deliver(to, { kind: "act", act: { op: "set-mode", mode: "plan" } });
        const document = yield* sessions.deliver(to, {
          kind: "app",
          request: { op: "document", call: "call-1" },
        });
        const limit = yield* sessions.deliver(to, { kind: "limit", turn: "turn-1" });
        const [session] = made;
        expect(session?.underCalls).toEqual([shown]);
        expect(session?.pages).toEqual([page]);
        expect(session?.scheduledSent).toEqual([run]);
        // Each under its own ID, which keeps it from being told twice; Continue
        // only while the turn it carries on is still the last.
        expect(session?.fromMatterSent).toEqual([
          { kind: "matter", ...report },
          { kind: "matter", id: continueId("turn-0"), text: CONTINUE_TEXT },
        ]);
        expect(session?.fromMatterAfter).toEqual([undefined, "turn-0"]);
        expect(session?.acts).toEqual(["set-mode plan"]);
        expect(session?.appAsked).toEqual([["document", "call-1"]]);
        expect(document).toMatchObject({ app: { call: "call-1" } });
        expect(limit).toEqual({ at: 1000, turn: "turn-1", engine: "claude" });
      }).pipe(Effect.provide(wholeFiles)),
    );
  });

  it.effect(
    "tells a message's news before its send resolves, however long news waits to batch",
    () =>
      Effect.gen(function* () {
        const { sessions, changes, descriptor } = yield* setup({ emitMs: 60_000 });
        yield* sessions.get(owner("c1-builder"), descriptor, "t");
        yield* sessions.send(owner("c1-builder"), {
          id: "m1",
          text: "Go",
          from: { kind: "person" },
        });
        expect(changes.some((change) => change.entries?.some((entry) => entry.id === "m1"))).toBe(
          true,
        );
      }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect("rests a connected agent once it has settled, and not while it works", () =>
    Effect.gen(function* () {
      const { sessions, made, descriptor } = yield* setup();
      yield* sessions.get(owner("c1-builder"), descriptor, "t");
      const [session] = made;
      if (!session) throw new Error("An agent");
      session.current = { ...session.current, connection: { state: "ready" }, running: true };
      session.hooks.changed();
      yield* TestClock.adjust(30);
      expect(session.rested).toBe(0);
      session.current = { ...session.current, running: false };
      session.hooks.changed();
      yield* TestClock.adjust(30);
      expect(session.rested).toBe(1);
    }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect("stops what an agent runs when its quark stops it", () =>
    Effect.gen(function* () {
      const { sessions, made, descriptor } = yield* setup();
      yield* sessions.get(owner("c1-builder"), descriptor, "t");
      yield* sessions.stop(owner("c1-builder"));
      expect(made[0]?.stopped).toBe(1);
    }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect(
    "tries a failed connection again with the journal's writes, and leaves a working one",
    () =>
      Effect.gen(function* () {
        const { sessions, made, descriptor } = yield* setup();
        yield* sessions.get(owner("c1-builder"), descriptor, "t");
        const [session] = made;
        if (!session) throw new Error("An agent");
        session.current = {
          ...session.current,
          connection: { state: "failed", problem: { message: "No route" } },
        };
        yield* sessions.retry(owner("c1-builder"));
        expect(session.opened).toBe(1);
        session.current = { ...session.current, connection: { state: "ready" } };
        yield* sessions.retry(owner("c1-builder"));
        expect(session.opened).toBe(1);
      }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect(
    "runs an agent's engine only for work: a message sent, or one waiting in its journal",
    () =>
      Effect.gen(function* () {
        const { sessions, made, descriptor } = yield* setup();
        yield* sessions.get(owner("c1-builder"), descriptor, "t");
        expect(made[0]?.opened).toBe(0);
        yield* sessions.send(owner("c1-builder"), {
          id: "m1",
          text: "Hello",
          from: { kind: "person" },
        });
        expect(made[0]?.opened).toBe(1);
        const restarted = yield* setup({ waiting: true });
        yield* restarted.sessions.get(owner("c1-builder"), restarted.descriptor, "t");
        expect(restarted.made[0]?.opened).toBe(1);
      }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect(
    "sends one message once however often its ID is sent, sharing one acknowledgement",
    () =>
      Effect.gen(function* () {
        const { sessions, made, descriptor } = yield* setup();
        yield* sessions.get(owner("c1-builder"), descriptor, "t");
        const message = { id: "m1", text: "Hello", from: { kind: "person" as const } };
        yield* Effect.all(
          [
            sessions.send(owner("c1-builder"), message),
            sessions.send(owner("c1-builder"), message),
          ],
          { concurrency: "unbounded" },
        );
        yield* sessions.send(owner("c1-builder"), message);
        expect(made[0]?.sent).toHaveLength(1);
      }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect("refuses a send its journal can't write, which waits there for retry", () =>
    Effect.gen(function* () {
      const { sessions, made, descriptor } = yield* setup();
      yield* sessions.get(owner("c1-builder"), descriptor, "t");
      if (made[0]) made[0].failing = true;
      expect(
        yield* code(
          sessions.send(owner("c1-builder"), { id: "m1", text: "Hi", from: { kind: "person" } }),
        ),
      ).toBe("AGENT_JOURNAL_FAILED");
    }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect("deletes and reopens in the order asked, so a reopen keeps its records", () =>
    Effect.gen(function* () {
      const { home, sessions, descriptor } = yield* setup();
      yield* sessions.get(owner("c1-builder"), descriptor, "t");
      yield* Effect.all(
        [sessions.delete(owner("c1-builder")), sessions.get(owner("c1-builder"), descriptor, "t")],
        { concurrency: "unbounded" },
      );
      expect(yield* loadDescriptor(home, "inst-a", "c1-builder")).toEqual(descriptor);
      expect(
        yield* code(
          sessions.send(owner("c1-builder"), { id: "m", text: "x", from: { kind: "person" } }),
        ),
      ).toBe("none");
    }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect("publishes a resting agent's saved choice without requiring it to connect", () =>
    Effect.gen(function* () {
      const { sessions, made, descriptor } = yield* setup();
      yield* sessions.get(owner("c1-builder"), descriptor, "t");
      const session = made[0];
      if (!session) throw new Error("No session");
      session.current = {
        ...session.current,
        options: [
          {
            id: "model",
            name: "Model",
            current: "sonnet",
            values: [
              { value: "sonnet", name: "Sonnet" },
              { value: "opus", name: "Opus" },
            ],
          },
        ],
      };
      yield* sessions.setOption(owner("c1-builder"), "model", "opus");
      const snapshot = yield* sessions.snapshotOf(owner("c1-builder"));
      expect(snapshot.view.connection.state).toBe("stopped");
      expect(snapshot.view.options).toMatchObject([
        {
          id: "model",
          current: "sonnet",
          choice: { value: "opus", state: "pending", when: "connection" },
        },
      ]);
    }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect(
    "brings a message that left the queue after what came before it went, as the journal keeps it",
    () =>
      Effect.gen(function* () {
        const { sessions, made, changes, descriptor } = yield* setup({ emitMs: 50 });
        yield* sessions.get(owner("c1-builder"), descriptor, "t");
        const hooks = made[0]?.hooks;
        if (!hooks) throw new Error("No session");
        const message = { kind: "user", id: "m1", at: 0, text: "Go" } as const;
        // Within one push: it waits, a line comes, then it goes.
        hooks.entries([{ ...message, delivery: { state: "queued", position: [1] } }]);
        hooks.entries([{ kind: "switch", id: "s1", at: 1, from: "claude", to: "codex" }]);
        hooks.entries([{ ...message, delivery: { state: "sending", turn: "t1" } }]);
        yield* TestClock.adjust(50);
        expect(
          changes.find((change) => change.entries?.length)?.entries?.map((entry) => entry.id),
        ).toEqual(["s1", "m1"]);
      }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect(
    "carries the agent's state with every piece of news, and numbers a snapshot before news it lacks",
    () =>
      Effect.gen(function* () {
        const { sessions, made, changes, descriptor } = yield* setup();
        yield* sessions.get(owner("c1-builder"), descriptor, "t");
        made[0]?.hooks.entries([
          { kind: "note", id: "n1", at: 0, text: "Streaming", tone: "info" },
        ]);
        const snapshot = yield* sessions.snapshotOf(owner("c1-builder"));
        yield* TestClock.adjust(30);
        const carrying = changes.find((change) =>
          change.entries?.some((entry) => entry.id === "n1"),
        );
        expect(carrying?.seq).toBeGreaterThan(snapshot.seq);
        expect(
          changes.every((change) => change.view !== undefined && change.settled !== undefined),
        ).toBe(true);
      }).pipe(Effect.provide(wholeFiles)),
  );

  it.effect("tells a new session the instructions it was reopened with", () =>
    Effect.gen(function* () {
      const { sessions, descriptors, descriptor } = yield* setup();
      yield* sessions.get(owner("c1-builder"), { ...descriptor, instructions: "Build it." }, "t");
      yield* sessions.get(owner("c1-builder"), { ...descriptor, instructions: "Review it." }, "t");
      expect(descriptors[0]?.().instructions).toBe("Review it.");
    }).pipe(Effect.provide(wholeFiles)),
  );
});
