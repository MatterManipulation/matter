import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { expect } from "vitest";
import { type ConversationError, OwnConversationGone } from "../src/agent/conversation-failures.ts";
import type { MatterSnapshot } from "../src/agent/conversation-news.ts";
import type { EngineSession } from "../src/agent/engine-session.ts";
import type { Parent } from "../src/agent/own-conversations.ts";
import { makeOwnConversations } from "../src/agent/own-conversations.ts";
import { loadSession, saveSession } from "../src/home/agent-sessions.ts";
import { conversationFiles, saveEngine } from "../src/home/conversation-files.ts";
import { helperFiles } from "../src/home/helpers.ts";
import { sideFiles } from "../src/home/sides.ts";
import type { Entry } from "../src/home/transcript.ts";
import type { HelperConversation } from "../src/sdk/conversations.ts";
import { inHome, wholeFiles } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

const entries: Entry[] = [
  { kind: "user", id: "m1", at: 1, text: "Plan it", delivery: { state: "accepted", turn: "t1" } },
  { kind: "start", id: "s1", at: 2, turn: "t1", engine: "claude" },
  {
    kind: "turn",
    id: "t1",
    at: 3,
    engine: "claude",
    outcome: "completed",
    checkpoint: { engine: "claude", session: "c-1", at: "m-9" },
  },
];

/** Matter's agent's side questions on `home`, each session a stand-in
 * that counts how many were made and closed. */
const own = Effect.fn("TestOwn.make")(function* (
  home: string,
  holdClose = false,
  helperPlace: (
    helper: HelperConversation,
  ) => Effect.Effect<
    { folder: string; copy?: string; untrustedFolder?: true },
    ConversationError
  > = () => Effect.die(new Error("No helpers in this test")),
  reading: (
    helper: HelperConversation,
  ) => Effect.Effect<MatterSnapshot | undefined, ConversationError> = () =>
    Effect.succeed(undefined),
) {
  const made: string[] = [];
  const folders = new Map<string, string>();
  const copies = new Map<string, string>();
  /** Each conversation made to run nothing its folder brings. */
  const untrusted = new Set<string>();
  const closed: string[] = [];
  /** Each option a session was asked to set, as `option=value`. */
  const options: string[] = [];
  /** Each mode the person chose for a helper, as `helper=mode`. */
  const modes: string[] = [];
  const entered = yield* Deferred.make<void>();
  const released = yield* Deferred.make<void>();
  const conversations = yield* makeOwnConversations({
    home,
    emitMs: 10,
    restMs: 60_000,
    helperPlace,
    reading,
    helperChanged: () => Effect.void,
    helperMode: (helper, mode) =>
      Effect.sync(() => {
        modes.push(`${helper.helper}=${mode}`);
      }),
    make: (conversation, _engine, { folder, copy, untrustedFolder }) =>
      Effect.sync(() => {
        const id = conversation.kind === "side" ? conversation.side : conversation.helper;
        made.push(id);
        folders.set(id, folder);
        if (copy !== undefined) copies.set(id, copy);
        if (untrustedFolder) untrusted.add(id);
        return {
          view: Effect.succeed({ engine: "claude", running: false }),
          transcript: () => Effect.succeed([]),
          setOption: (option: string, value: string) =>
            Effect.sync(() => {
              options.push(`${option}=${value}`);
            }),
          load: () => Effect.void,
          continueCutOff: () => Effect.void,
          leave: () => Effect.void,
          release: () => Effect.void,
          close: () =>
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(holdClose ? Deferred.await(released) : Effect.void),
              Effect.andThen(
                Effect.sync(() => {
                  closed.push(id);
                }),
              ),
            ),
        } as unknown as EngineSession;
      }),
    changed: () => {},
    log: () => {},
  });
  yield* Effect.addFinalizer(() => Deferred.succeed(released, undefined));
  const files = conversationFiles(join(home, "agent"));
  yield* Effect.promise(async () => {
    await mkdir(files.folder, { recursive: true });
    await inHome(
      home,
      saveSession(files.session("claude"), { origin: { kind: "fresh" }, choices: {} }),
    );
  });
  const parent: Parent = {
    conversation: { kind: "matter" },
    title: "Matter",
    files,
    entries,
    folder: join(home, "workshop"),
  };
  return {
    conversations,
    parent,
    made,
    folders,
    copies,
    untrusted,
    closed,
    options,
    modes,
    entered: Deferred.await(entered),
    release: Deferred.succeed(released, undefined),
  };
});

it.effect(
  "a side question being closed is gone at once: nothing reopens it while its engine ends",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("own-close"));
      const { conversations, parent, made, closed, release, entered } = yield* own(home, true);
      const address = yield* conversations.side(parent);
      yield* conversations.hold(address);
      const before = made.length;
      const closing = yield* conversations.closeSide(address).pipe(Effect.forkScoped);
      yield* entered;
      // Read while its engine still ends: refused, never made again.
      expect(yield* Effect.flip(conversations.hold(address))).toMatchObject({
        code: "CONVERSATION_GONE",
      });
      yield* release;
      yield* Fiber.join(closing);
      expect(made).toHaveLength(before);
      expect(yield* Effect.flip(conversations.hold(address))).toMatchObject({
        code: "CONVERSATION_GONE",
      });
      expect(closed).toHaveLength(1);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a side question works in its parent's folder, forks it in its engine's read-only mode, kept by that session alone, and one another process made is gone",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("own-folder"));
      const { conversations, parent, folders } = yield* own(home);
      const repository = join(home, "repository");
      const side = yield* conversations.side({ ...parent, folder: repository });
      expect(yield* loadSession(sideFiles(home, side.side).session("claude"))).toMatchObject({
        mode: "plan",
        origin: { kind: "fork", session: "c-1", at: "m-9", ephemeral: true },
      });
      yield* conversations.hold(side);
      expect(folders.get(side.side)).toBe(repository);
      // Another process's, as one a crash left, is gone, and goes as this one starts.
      const after = yield* own(home);
      expect(yield* Effect.flip(after.conversations.hold(side))).toMatchObject({
        code: "CONVERSATION_GONE",
      });
      yield* after.conversations.start();
      expect(existsSync(sideFiles(home, side.side).folder)).toBe(false);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a side question stays read-only: its permissions and a plan's Implement are refused",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("own-read-only"));
      const { conversations, parent } = yield* own(home);
      const side = yield* conversations.side(parent);
      for (const act of [
        { op: "set-mode", mode: "bypassPermissions" },
        { op: "implement", proposal: "p1" },
      ] as const)
        expect(yield* Effect.flip(conversations.deliver(side, { kind: "act", act }))).toMatchObject(
          { code: "SIDE_READ_ONLY" },
        );
      expect(
        yield* Effect.flip(
          conversations.deliver(side, {
            kind: "window",
            request: { op: "switch-engine", engine: "codex" },
          }),
        ),
      ).toMatchObject({ code: "SIDE_ENGINE_FIXED" });
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect("a helper's conversation is opened in the place its record names, and on its copy", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("own-helper-copy"));
    const { conversations, folders, copies } = yield* own(home, false, () =>
      Effect.succeed({ folder: join(home, "copy"), copy: "copy-1" }),
    );
    const helper: HelperConversation = {
      kind: "helper",
      parent: { kind: "matter" },
      helper: "c".repeat(32),
    };
    yield* saveEngine(helperFiles(home, helper), "codex");
    yield* conversations.hold(helper);
    expect(folders.get(helper.helper)).toBe(join(home, "copy"));
    expect(copies.get(helper.helper)).toBe("copy-1");
  }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a side question of an agent that runs nothing its folder brings runs none of it either, and one of any other agent is as before",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("own-side-untrusted"));
      const { conversations, parent, untrusted } = yield* own(home);
      const checkout = join(home, "checkout");
      const side = yield* conversations.side({
        ...parent,
        folder: checkout,
        untrustedFolder: true,
      });
      const plain = yield* conversations.side(parent);
      yield* conversations.hold(side);
      yield* conversations.hold(plain);
      expect([...untrusted]).toEqual([side.side]);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a helper whose place runs nothing its folder brings, on its copy too, is made so, and one whose place doesn't isn't",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("own-helper-untrusted"));
      const helperOf = (id: string): HelperConversation => ({
        kind: "helper",
        parent: { kind: "matter" },
        helper: id.repeat(32),
      });
      const [reviewer, copied, builder] = [helperOf("a"), helperOf("b"), helperOf("c")];
      const { conversations, untrusted } = yield* own(home, false, (helper) =>
        Effect.succeed(
          helper.helper === reviewer.helper
            ? { folder: join(home, "checkout"), untrustedFolder: true as const }
            : helper.helper === copied.helper
              ? { folder: join(home, "copy"), copy: "copy-1", untrustedFolder: true as const }
              : { folder: join(home, "own") },
        ),
      );
      for (const helper of [reviewer, copied, builder]) {
        yield* saveEngine(helperFiles(home, helper), "codex");
        yield* conversations.hold(helper);
      }
      expect([...untrusted].sort()).toEqual([reviewer.helper, copied.helper]);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect("a helper of an earlier life of its parent's quark agent is not the one held now", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("own-helper-life"));
    // Only the agent's life r1 is open: r2 is gone.
    const { conversations, made } = yield* own(home, false, ({ parent }) =>
      parent.kind === "quark" && parent.record === "r1"
        ? Effect.succeed({ folder: join(home, "work") })
        : Effect.fail(new OwnConversationGone({})),
    );
    const of = (record: string): HelperConversation => ({
      kind: "helper",
      parent: { kind: "quark", installation: "inst", key: "k", record },
      helper: "a".repeat(32),
    });
    yield* saveEngine(helperFiles(home, of("r1")), "codex");
    yield* conversations.hold(of("r1"));
    expect(made).toHaveLength(1);
    const other = yield* conversations.hold(of("r2")).pipe(Effect.flip);
    expect(other).toBeInstanceOf(OwnConversationGone);
    expect(made).toHaveLength(1);
  }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a helper's model, effort and mode are the person's to change; its engine stays as started",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("own-helper-options"));
      const { conversations, options, modes } = yield* own(home, false, () =>
        Effect.succeed({ folder: join(home, "workshop") }),
      );
      const helper: HelperConversation = {
        kind: "helper",
        parent: { kind: "matter" },
        helper: "b".repeat(32),
      };
      yield* saveEngine(helperFiles(home, helper), "claude");
      yield* conversations.deliver(helper, {
        kind: "window",
        request: { op: "set-option", option: "model", value: "haiku" },
      });
      expect(options).toEqual(["model=haiku"]);
      // The person's pick of its mode goes to `Helpers`, which keeps it.
      yield* conversations.deliver(helper, {
        kind: "act",
        act: { op: "set-mode", mode: "bypassPermissions" },
      });
      expect(modes).toEqual([`${"b".repeat(32)}=bypassPermissions`]);
      expect(
        yield* Effect.flip(
          conversations.deliver(helper, {
            kind: "window",
            request: { op: "switch-engine", engine: "codex" },
          }),
        ),
      ).toMatchObject({ code: "HELPER_FIXED" });
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a helper whose tree another computer started is closed reads from what is kept, and nothing of it opens",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("own-kept"));
      const kept: MatterSnapshot = {
        seq: 0,
        view: { engine: "codex", running: false } as never,
        settled: true,
        answered: true,
        entries,
        places: {},
        feed: "f",
        told: {},
      };
      const helper: HelperConversation = {
        kind: "helper",
        parent: {
          kind: "computer",
          device: "6f0c1a52-1111-4c2b-9a3e-1d2c3b4a5f60",
          tree: "a".repeat(32),
        },
        helper: "a".repeat(32),
      };
      const { conversations, made } = yield* own(home, false, undefined, (asked) =>
        Effect.succeed(asked.helper === helper.helper ? kept : undefined),
      );
      expect(yield* conversations.snapshot(helper)).toEqual(kept);
      expect(made).toEqual([]);
    }).pipe(Effect.provide(wholeFiles)),
);
