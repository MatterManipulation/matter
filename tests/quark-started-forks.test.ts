import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { EngineSessionGone } from "../src/agent/drivers/engine.ts";
import { checkFork } from "../src/agent/quark-fork-check.ts";
import { loadSession } from "../src/home/agent-sessions.ts";
import { openJournal } from "../src/home/conversation-files.ts";
import { agentFiles } from "../src/home/quark-agents.ts";
import { EndpointAccess } from "../src/quark-host/endpoint-access.ts";
import { endpointAccessOf } from "./endpoint-access-of.ts";
import { wholeFiles } from "./home.ts";
import { owner, setup } from "./quark-session-harness.ts";
import { sessionHarness, textOf } from "./session-harness.ts";

const checkpoint = { engine: "codex" as const, session: "original", at: "engine-turn" };
const turn = {
  kind: "turn" as const,
  id: "turn",
  at: 1,
  engine: "codex" as const,
  outcome: "completed" as const,
  checkpoint,
};

it.effect(
  "a quark's fork copies the chosen prefix and fork line, preserves its origin and refuses a taken key",
  () =>
    Effect.gen(function* () {
      const h = yield* setup();
      const original = yield* h.sessions.get(
        owner("original"),
        { ...h.descriptor, engine: "codex" },
        "token",
      );
      const running = h.made[0];
      if (!running) throw new Error("The origin opened");
      running.current.running = true;
      const before = yield* h.sessions.snapshotOf(owner("original"));
      const from = {
        kind: "quark" as const,
        installation: "inst-a",
        key: "original",
        record: original.record,
      };
      const parent = {
        ...(yield* h.sessions.parentOf(from)),
        entries: [turn, { ...turn, id: "later" }],
      };
      const folder = join(h.home, "other");
      yield* Effect.promise(() => mkdir(folder));
      const into = { key: "branch", folder, name: "Branch" };
      const fork = yield* h.sessions.fork(from, parent, "turn", into, false);
      const files = agentFiles(h.home, "inst-a", fork.key);
      const entries = (yield* openJournal(files)).list();
      expect(entries).toEqual([
        expect.objectContaining({
          kind: "fork",
          from: { conversation: from, turn: "turn", title: "Builder" },
        }),
        turn,
      ]);
      expect(yield* loadSession(files.session("codex"))).toMatchObject({
        origin: { kind: "fork", session: "original", at: "engine-turn", folder: h.folder },
      });
      expect(yield* h.sessions.snapshotOf(owner("original"))).toEqual(before);
      expect(
        yield* h.sessions.fork(from, parent, "turn", into, false).pipe(Effect.result),
      ).toMatchObject({ _tag: "Failure", failure: { code: "AGENT_EXISTS" } });
      expect(
        yield* h.sessions.snapshotOf(owner("original", "another-quark")).pipe(Effect.result),
      ).toMatchObject({ _tag: "Failure", failure: { code: "AGENT_NOT_OPEN" } });
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect("fork refusals carry their reason and the checkpoint engine's limit", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    const original = yield* h.sessions.get(owner("original"), h.descriptor, "token");
    const parent = yield* h.sessions.parentOf({
      kind: "quark",
      ...owner("original"),
      record: original.record,
    });
    for (const [engine, entries, folder, reason, fork] of [
      [
        "claude",
        [{ ...turn, checkpoint: { ...checkpoint, engine: "claude" } }],
        "/elsewhere",
        "folder",
        "same-folder",
      ],
      ["codex", [], undefined, "turn", "anywhere"],
      ["codex", [{ ...turn, checkpoint: undefined }], undefined, "turn", "anywhere"],
      // Antigravity cuts no conversation: its turns hold no checkpoint.
      ["antigravity", [{ ...turn, checkpoint: undefined }], undefined, "unsupported", "none"],
    ] as const) {
      expect(
        yield* checkFork({ ...parent, entries }, "turn", engine, folder).pipe(Effect.result),
      ).toMatchObject({ _tag: "Failure", failure: { code: "AGENT_FORK_REFUSED", reason, fork } });
    }
  }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a folder that names the parent's own place, by another spelling or through a link, is the parent's folder as recorded",
  () =>
    Effect.gen(function* () {
      const h = yield* setup();
      const original = yield* h.sessions.get(owner("original"), h.descriptor, "token");
      const parent = {
        ...(yield* h.sessions.parentOf({
          kind: "quark",
          ...owner("original"),
          record: original.record,
        })),
        entries: [{ ...turn, checkpoint: { ...checkpoint, engine: "claude" as const } }],
      };
      const link = join(h.home, "link-to-folder");
      yield* Effect.promise(() => symlink(parent.folder, link, "junction"));
      // Claude forks only in the same folder: each of these is that folder.
      for (const spelled of [undefined, `${parent.folder}${sep}`, join(parent.folder, "."), link])
        expect([spelled, yield* checkFork(parent, "turn", "claude", spelled)]).toEqual([
          spelled,
          parent.folder,
        ]);
      const other = join(h.home, "other");
      yield* Effect.promise(() => mkdir(other));
      expect(yield* checkFork(parent, "turn", "claude", other).pipe(Effect.flip)).toMatchObject({
        reason: "folder",
      });
      // Codex forks anywhere: another folder is the fork's own.
      const anywhere = { ...parent, entries: [turn] };
      expect(yield* checkFork(anywhere, "turn", "codex", other)).toBe(other);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "the driver gets the source folder and lost forks start fresh, reading the conversation and saying so",
  () =>
    Effect.gen(function* () {
      const saved = {
        origin: {
          kind: "fork" as const,
          session: "original",
          at: "engine-turn",
          folder: "/source",
        },
        seen: "turn",
      };
      const h = yield* sessionHarness({}, { saved });
      yield* h.session.open();
      expect((yield* h.opened).start).toMatchObject({
        from: { session: "original", at: "engine-turn", folder: "/source" },
      });
      const gone = yield* sessionHarness(
        {
          session: (c) =>
            "from" in c.start
              ? Effect.fail(new EngineSessionGone({ message: "Lost" }))
              : Effect.succeed({}),
        },
        {
          saved,
          written: `${JSON.stringify({ kind: "agent", id: "answer", at: 1, turn: "turn", engine: "claude", text: "Earlier answer" })}\n`,
        },
      );
      yield* gone.session.send({ text: "Continue" });
      yield* gone.opened;
      const fresh = yield* gone.opened;
      const prompt = yield* Queue.take(fresh.prompts);
      expect(textOf(prompt)).toContain("Earlier answer");
      expect(gone.of("note").some((entry) => entry.text.includes("couldn't fork"))).toBe(true);
      yield* gone.finish(fresh, prompt.turn);
    }),
);

it.effect(
  "a fork session without a source folder reads, meaning its own folder, and a legacy flat fork file is refused",
  () =>
    Effect.gen(function* () {
      const h = yield* setup();
      const path = join(h.home, "session.json");
      const bytes =
        '{"origin":{"kind":"fork","session":"original","at":"engine-turn"},"choices":{},"seen":"turn"}\n';
      yield* Effect.promise(() => writeFile(path, bytes));
      expect(yield* Effect.promise(() => readFile(path, "utf8"))).toBe(bytes);
      expect(yield* loadSession(path)).toMatchObject({
        origin: { kind: "fork", session: "original", at: "engine-turn" },
      });
      yield* Effect.promise(() =>
        writeFile(
          path,
          '{"choices":{},"seen":"turn","fork":{"session":"original","at":"engine-turn"}}\n',
        ),
      );
      expect(yield* Effect.flip(loadSession(path))).toMatchObject({
        code: "HOME_FILE_UNREADABLE",
      });
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect("the fork broker uses channel identity and refuses an installation in the request", () =>
  Effect.gen(function* () {
    const { answerAgentsRequest } = yield* Effect.promise(
      () => import("../src/server/quark-agents.ts"),
    );
    const { agentsRequestSchema } = yield* Effect.promise(
      () => import("../src/quark-host/agents-broker.ts"),
    );
    const request = {
      op: "fork" as const,
      key: "original",
      turn: "ended",
      into: { key: "branch" },
    };
    expect(
      Result.isSuccess(
        Schema.decodeUnknownResult(agentsRequestSchema, { onExcessProperty: "error" })({
          ...request,
          installation: "victim",
        }),
      ),
    ).toBe(false);
    const received: unknown[] = [];
    const { Agent } = yield* Effect.promise(() => import("../src/server/agent.ts"));
    const { ForksInProgress } = yield* Effect.promise(
      () => import("../src/server/forks-in-progress.ts"),
    );
    const agent = {
      quarkAgent: (owner: unknown, request: unknown) =>
        Effect.sync(() => void received.push({ owner, request })),
    } as unknown as (typeof Agent)["Service"];
    yield* answerAgentsRequest(
      { id: "quark", installation: "channel-owner", revision: "r" },
      "Quark",
      request,
    ).pipe(
      Effect.provideService(Agent, agent),
      Effect.provideService(EndpointAccess, endpointAccessOf()),
      Effect.provide(ForksInProgress.layer),
    );
    expect(received).toEqual([
      {
        owner: {
          installation: "channel-owner",
          key: "original",
          quark: { id: "quark", title: "Quark" },
        },
        request: { op: "fork", turn: "ended", into: { key: "branch" } },
      },
    ]);
  }),
);
