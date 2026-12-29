import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import { AGY_MODES } from "../src/agent/drivers/antigravity-catalogue.ts";
import { MODES as CLAUDE_MODES } from "../src/agent/drivers/claude-sdk.ts";
import { MODES as CODEX_MODES } from "../src/agent/drivers/codex-config.ts";
import type { EngineDriver, EngineOption } from "../src/agent/drivers/engine.ts";
import { ENGINE_MODES as OPENCODE_MODES } from "../src/agent/drivers/opencode-modes.ts";
import { PI_MODES } from "../src/agent/drivers/pi-catalogue.ts";
import type { EngineSession, SessionDeps } from "../src/agent/engine-session.ts";
import type { EngineId } from "../src/agent/engines.ts";
import {
  type Helpers,
  type HelpersDeps,
  makeHelpers,
  type ParentSession,
} from "../src/agent/helpers.ts";

import { toolEntryId } from "../src/agent/tool-calls.ts";
import type { HelperRecord } from "../src/home/helpers.ts";
import type { FollowedRecord } from "../src/home/helpers-elsewhere.ts";
import type { Entry } from "../src/home/transcript.ts";
import { helperHere } from "../src/sdk/agent-entries.ts";
import type { AgentAccess } from "../src/sdk/agents.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { type HelperConversation, type HelperTree, sameTree } from "../src/sdk/conversations.ts";
import type { FakeConnection } from "./fake-engine.ts";
import { sessionHarness } from "./session-harness.ts";
import { catalogue } from "./session-scenarios.ts";

type Harness = Effect.Success<ReturnType<typeof sessionHarness>>;

/** One helper's files, as `Helpers.create` wrote them. */
interface Made {
  record: HelperRecord;
  engine: EngineId;
  start: { mode: string; choices: Readonly<Record<string, string>> };
  /** Its journal as last written, for one opened again. */
  written?: string;
  harness?: Harness;
  /** Closing: its news no longer reaches `Helpers`, as its holder's feed closes first. */
  quiet?: true;
}

/**
 * Matter's agent's conversation on `parent`, its helpers on the other engines
 * run by `Helpers`, each a session of its own on a fake engine: what the
 * agent process's holder does, without its files. Each helper's news reaches
 * `Helpers` as its holder's feed would tell it.
 */
export const helperHarness = Effect.fn("HelperHarness.make")(function* (
  options: {
    parent?: EngineId;
    access?: AgentAccess;
    installed?: boolean;
    held?: readonly EngineOption[];
    driver?: EngineDriver;
    /** The person's last pick for a helper's engine. */
    childScript?: Parameters<typeof sessionHarness>[0];
    parentScript?: Parameters<typeof sessionHarness>[0];
    childDeps?: Partial<SessionDeps>;
    /** Other computers, as main asks them: none answers unless a test says. */
    elsewhere?: Partial<HelpersDeps["elsewhere"]>;
    /** The parent's agent is on another computer: what it is told is kept by what it is. */
    told?: NonNullable<ParentSession["told"]>;
    /** With `told`: told that nothing of its root is left to tell. */
    settled?: NonNullable<ParentSession["settled"]>;
    /** Whose tree it is; none, Matter's agent's. */
    tree?: HelperTree;
    /** Its agent runs nothing its folder brings, as a quark's read-only agent. */
    untrustedFolder?: true;
    /** A quark's worktrees, as main asks it: a helper whose record has a copy opens it. */
    copies?: {
      plan: HelpersDeps["plan"];
      open(copy: string): NonNullable<SessionDeps["copy"]>;
    };
  } = {},
) {
  const scope = yield* Effect.scope;
  const tree: HelperTree = options.tree ?? { kind: "matter" };
  const fixed = {
    claude: CLAUDE_MODES,
    codex: CODEX_MODES,
    opencode: OPENCODE_MODES,
    pi: PI_MODES,
    antigravity: AGY_MODES,
  };
  const modesFor = (engine: EngineId) => [...fixed[engine]];
  const parentEngine = options.parent ?? "claude";
  const made = new Map<string, Made>();
  /** Each journal read without opening its helper, by the helper's ID. */
  const journalsRead: string[] = [];
  const run = Effect.runForkWith(yield* Effect.context<never>());
  /** Each helper as it is opened, by its ID. */
  const openings = yield* Effect.acquireRelease(Queue.unbounded<string>(), Queue.shutdown);
  let parent: Harness | undefined;
  let helpers: Helpers;
  /** What the index of helpers on other computers holds, and its counts. */
  const index: {
    current: readonly FollowedRecord[];
    counts?: ReadonlyMap<string, number>;
  } = { current: [] };
  const openHelper = (address: HelperConversation, one: Made): Effect.Effect<EngineSession> =>
    Effect.gen(function* () {
      if (one.harness) return one.harness.session as EngineSession;
      const harness: Harness = yield* sessionHarness(
        {
          engine: one.engine,
          catalogue: { ...catalogue, modes: modesFor(one.engine) },
          ...options.childScript,
        },
        {
          ...(one.written === undefined ? {} : { written: one.written }),
          saved: { mode: one.start.mode, choices: { ...one.start.choices } },
          deps: {
            engine: one.engine,
            cwd: "/work",
            endpoint: { url: "http://127.0.0.1:9/mcp", token: "test-token" },
            ...(options.driver ? { driver: options.driver } : {}),
            bound: () => helpers.bound(address),
            beforeTurn: () => helpers.beforeTurn(address).pipe(Effect.as(true)),
            // It starts helpers of its own, beside it in its tree.
            helpers: helpers.forStarter(address, one.engine),
            continues: () => Effect.succeed("always" as const),
            ...(one.record.copy && options.copies
              ? { copy: options.copies.open(one.record.copy.id) }
              : {}),
            ...options.childDeps,
          },
          onChanged: () => {
            if (!one.quiet) run(helpers.heard(address));
          },
        },
      ).pipe(Scope.provide(scope), Effect.orDie);
      one.harness = harness;
      yield* Queue.offer(openings, address.helper);
      return harness.session as EngineSession;
    });
  const helpersDeps: HelpersDeps = {
    engine: () => ({
      installed: () => options.installed ?? true,
      options: () => Effect.succeed(options.held),
    }),
    parent: () =>
      Effect.sync(() => {
        if (!parent) throw new Error("The parent isn't open yet");
        const session = options.told
          ? {
              ...parent.session,
              told: options.told,
              ...(options.settled ? { settled: options.settled } : {}),
            }
          : parent.session;
        return {
          session,
          stamp: { kind: "matter" } as const,
          ...(options.untrustedFolder ? { untrustedFolder: options.untrustedFolder } : {}),
        };
      }),
    plan: (of, ask) =>
      options.copies
        ? options.copies.plan(of, ask)
        : Effect.die(new Error("No worktrees in this test")),
    starting: (_engine, given) => Effect.succeed(given),
    create: (address, record, engine, start) =>
      Effect.sync(() => {
        made.set(address.helper, { record, engine, start });
      }),
    elsewhere: {
      ask: (computer) =>
        Effect.fail(
          matterFailureOf({ code: "COMPUTER_NOT_ADDED", message: `No ${computer} here` }),
        ),
      load: Effect.sync(() => index.current),
      // A write takes its time, as the disk's does.
      save: (records) =>
        Effect.andThen(
          Effect.yieldNow,
          Effect.sync(() => {
            index.current = records;
          }),
        ),
      open: (counts) => {
        index.counts = counts;
      },
      ...options.elsewhere,
    },
    keep: (address, record) =>
      Effect.sync(() => {
        const one = made.get(address.helper);
        if (one) one.record = record;
      }),
    open: (address) =>
      Effect.gen(function* () {
        // Its files are its parent's: another parent finds none.
        if (!sameTree(address.parent, tree)) return undefined;
        const one = made.get(address.helper);
        if (!one) return undefined;
        return { session: yield* openHelper(address, one), record: one.record };
      }),
    journal: (address) =>
      Effect.gen(function* () {
        journalsRead.push(address.helper);
        const one = made.get(address.helper);
        if (one?.harness) return yield* one.harness.session.transcript();
        // Each record as it was last written, as the journal keeps it.
        const entries = new Map<string, Entry>();
        for (const line of (one?.written ?? "").split("\n").filter(Boolean)) {
          const entry = JSON.parse(line) as Entry;
          entries.set(entry.id, entry);
        }
        return [...entries.values()];
      }),
    log: () => {},
  };
  /** Helpers of one run of Matter, over what is kept; its end ends what it runs. */
  const runOfHelpers = Effect.gen(function* () {
    const ends = yield* Scope.fork(scope);
    return { ends, helpers: yield* Scope.provide(makeHelpers(helpersDeps), ends) };
  });
  let matter = yield* runOfHelpers;
  helpers = matter.helpers;
  /** The parent's connection, once its first message opened it. */
  const connected: { current?: FakeConnection } = {};
  const parentOn = (engine: EngineId, written?: string) =>
    sessionHarness(
      {
        engine,
        catalogue: { ...catalogue, modes: modesFor(engine) },
        ...options.parentScript,
      },
      {
        ...(options.access ? { access: options.access } : {}),
        ...(written === undefined ? {} : { written }),
        deps: { engine, helpers: helpers.forStarter(tree, engine) },
      },
    );
  let current: Harness = yield* parentOn(parentEngine);
  parent = current;
  // As the agent process starts: the helpers on other computers, from the index.
  yield* helpers.beginElsewhere();
  /** The person switches the parent's engine: its session closes, and one
   * on `engine` takes its place. */
  const switchParent = Effect.fn("HelperHarness.switchParent")(function* (
    engine: "claude" | "codex",
  ) {
    yield* current.session.close("Engine changed");
    current = yield* parentOn(engine);
    parent = current;
    delete connected.current;
  });
  /** Matter quits and starts again: its parent and its helpers made anew,
   * from what the parent's journal and the index kept. */
  const restart = Effect.fn("HelperHarness.restart")(function* () {
    yield* Scope.close(matter.ends, Exit.void);
    yield* current.session.close("Matter quit", "clean");
    const written = current.disk.text;
    matter = yield* runOfHelpers;
    helpers = matter.helpers;
    current = yield* parentOn(parentEngine, written);
    parent = current;
    delete connected.current;
    yield* helpers.beginElsewhere();
  });
  /** The helper `id`'s harness, once it was opened. */
  const child = (id: string): Harness => {
    const harness = made.get(id)?.harness;
    if (!harness) throw new Error(`Helper ${id} isn't open`);
    return harness;
  };
  /** The helper `id`'s harness once it opens (again). */
  const whenOpen = (id: string): Effect.Effect<Harness> =>
    Effect.suspend(() => {
      const harness = made.get(id)?.harness;
      return harness
        ? Effect.succeed(harness)
        : Queue.take(openings).pipe(Effect.andThen(() => whenOpen(id)));
    });
  /** Its conversation closes, as with its parent's quark or Matter's quit,
   * its journal kept: opened again, it reads what was written. */
  const closeChild = Effect.fn("HelperHarness.closeChild")(function* (id: string, cutOff: boolean) {
    const one = made.get(id);
    if (!one?.harness) return;
    one.quiet = true;
    yield* one.harness.session.close("Matter quit", cutOff ? "clean" : undefined);
    one.written = one.harness.disk.text;
    one.harness = undefined;
    delete one.quiet;
    helpers.released({ kind: "helper", parent: tree, helper: id });
  });
  return {
    get helpers() {
      return helpers;
    },
    restart,
    /** The parent, on the engine it runs on now. */
    get parent() {
      return current;
    },
    switchParent,
    connected,
    child,
    whenOpen,
    closeChild,
    made,
    journalsRead,
    index,
  };
});

export type HelperHarness = Effect.Success<ReturnType<typeof helperHarness>>;

/** Lets forked work reach where it waits: news is read in forks. */
export const settle = Effect.repeat(Effect.yieldNow, { times: 200 });

/** A turn of the parent's own, running. */
export const parentTurn = Effect.fn(function* (h: HelperHarness, text: string) {
  yield* h.parent.session.send({ text });
  // Its first message connects it; the rest go on the same connection.
  const c = h.connected.current ?? (yield* h.parent.opened);
  h.connected.current = c;
  return { c, p: yield* Queue.take(c.prompts) };
});

/** The parent's agent calls the start tool in a turn of its own, which ends
 * once the start has answered: the call's record is the helper's row. */
export const call = Effect.fn(function* (
  h: HelperHarness,
  id: string,
  input: Record<string, unknown>,
  /** The other computer its `on` named, as the endpoint resolved it. */
  on?: { id: string; name: string; device: string },
) {
  const { c: connection, p } = yield* parentTurn(h, `Work ${id}`);
  yield* connection.emit({
    kind: "tool",
    turn: p.turn,
    call: id,
    report: { title: String(input.description), status: "in_progress" },
  });
  yield* h.parent.whenEntry((entry) => entry.kind === "tool" && entry.id === row(id));
  const engine = (yield* h.parent.session.view).engine;
  // Naming an earlier helper's ID, it sends that helper a message.
  const answer =
    typeof input.subagent === "string"
      ? yield* h.parent.session.subagent({
          tool: "send",
          input: { subagent: input.subagent, message: input.prompt },
        })
      : yield* h.parent.session.subagent({
          tool: "start",
          input,
          call:
            engine === "codex"
              ? { engine: "codex", call: id, thread: "fake-1" }
              : { engine: "claude", call: id },
          ...(on ? { on } : {}),
        });
  yield* h.parent.finish(connection, p.turn);
  return { ...answer, id: yield* helperOf(h.parent, id), row: row(id) };
});
export const row = (call: string) => toolEntryId("fake-1", call);
/** The row of the call `id` in the parent's journal, as written now. */
export const rowOf = (h: HelperHarness, id: string) =>
  Effect.map(h.parent.session.transcript(), (entries) => {
    const entry = entries.find((each) => each.id === row(id));
    return entry?.kind === "tool" ? entry.subagent : undefined;
  });
/** What a helper is started with where what it does isn't the test's. */
export const review = { engine: "codex", description: "Review", prompt: "Review it." };
/** A helper the parent's agent started with `input`, at work on its first turn. */
export const atWork = Effect.fn(function* (
  h: HelperHarness,
  input: Record<string, unknown> = review,
  id = "sa1",
) {
  const started = yield* call(h, id, input);
  const child = h.child(started.id);
  const c = yield* child.opened;
  return { id: started.id, child, c, work: yield* Queue.take(c.prompts) };
});
/** The helper the call `call` started, as its row in `starter`'s journal
 * names it (an engine that names no call gets a row of its own, the
 * newest): an agent reads no ID, a test needs one to reach its files. */
const helperOf = Effect.fn(function* (
  starter: Effect.Success<ReturnType<typeof sessionHarness>>,
  call: string,
) {
  const rows = (yield* starter.session.transcript()).flatMap((each) =>
    each.kind === "tool" && helperHere(each.subagent?.helper)
      ? [{ id: each.id, helper: helperHere(each.subagent?.helper) }]
      : [],
  );
  return (rows.find((each) => each.id === row(call)) ?? rows.at(-1))?.helper ?? "";
});

/** The helper `starter`'s agent calls the start tool in its running turn
 * `turn`: the call's record is the new helper's row, in the helper's own
 * conversation. */
export const startIn = Effect.fn(function* (
  starter: Effect.Success<ReturnType<typeof sessionHarness>>,
  connection: FakeConnection,
  turn: string,
  id: string,
  input: Record<string, unknown>,
) {
  yield* connection.emit({
    kind: "tool",
    turn,
    call: id,
    report: { title: String(input.description), status: "in_progress" },
  });
  yield* starter.whenEntry((entry) => entry.kind === "tool" && entry.id === row(id));
  const engine = (yield* starter.session.view).engine;
  const answer = yield* starter.session.subagent({
    tool: "start",
    input,
    ...(engine === "codex"
      ? { call: { engine: "codex", call: id, thread: "fake-1" } }
      : engine === "claude"
        ? { call: { engine: "claude", call: id } }
        : {}),
  });
  return { ...answer, id: yield* helperOf(starter, id) };
});
