import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { EngineSignedOut } from "../src/agent/drivers/engine.ts";
import { type Engine, makeEngine, type SignInChecks } from "../src/agent/engine.ts";
import type { EngineCommand } from "../src/agent/engine-command.ts";
import {
  makeEngineSession,
  type SessionDeps,
  type SessionFile,
} from "../src/agent/engine-session.ts";
import { type AgentAccess, startMode } from "../src/agent/engines.ts";
import type { SessionView } from "../src/agent/view.ts";
import { fileFailure, writeFailure } from "../src/home/file.ts";
import { type Entry, Transcript, TranscriptFileFailure } from "../src/home/transcript.ts";
import { type CodedFailure, isCodedFailure } from "../src/sdk/coded-error.ts";
import { fakeEngine } from "./fake-engine.ts";
import { withoutTime } from "./sent-time.ts";
import { catalogue } from "./session-scenarios.ts";

export const textOf = (prompt: { input: readonly { kind: string; text?: string }[] }) =>
  withoutTime(
    prompt.input
      .filter((part) => part.kind === "text")
      .map((part) => part.text)
      .join(""),
  );

/** A sign-in command the test scripts: what it prints, what it is typed, how it exits. */
export const signInProcess = Effect.gen(function* () {
  const said = yield* Queue.unbounded<string, Cause.Done>();
  const started = yield* Deferred.make<void>();
  const exit = yield* Deferred.make<number | null>();
  const written: string[] = [];
  const process: EngineCommand = {
    output: Stream.fromQueue(said),
    write: (text) =>
      Effect.sync(() => {
        written.push(text);
      }),
    exited: Deferred.await(exit),
  };
  return {
    start: Deferred.succeed(started, undefined).pipe(Effect.as(process)),
    written,
    listening: Deferred.await(started),
    output: (text: string) => Queue.offer(said, text),
    /** It exits, its output closed first, as a process's is. */
    finish: (code: number) => Queue.end(said).pipe(Effect.andThen(Deferred.succeed(exit, code))),
  };
});

export const sessionHarness = Effect.fn("SessionHarness.make")(function* (
  script: Parameters<typeof fakeEngine>[0] = {},
  options: {
    saved?: Partial<SessionFile>;
    written?: string;
    access?: AgentAccess | null;
    deps?: Partial<SessionDeps>;
    installed?: boolean;
    /** The engine's sign-in command, scripted; none is expected otherwise. */
    signIn?: Effect.Effect<EngineCommand, CodedFailure>;
    /** Its checks of the link it prints and a code pasted to it. */
    signInChecks?: SignInChecks;
    /** Told each time the view changes, as a holder's feed is. */
    onChanged?: () => void;
    /** A conversation's feed over this session, told what its holder's is:
     * each batch of entries, and each message kept or refused. */
    feed?: {
      entries(batch: Entry[]): void;
      settle(id: string, problem?: { message: string; code?: string }): void;
    };
  } = {},
) {
  const engine = yield* fakeEngine({
    catalogue,
    ...script,
    session: (connection) =>
      Effect.gen(function* () {
        const identity = yield* script.identity ??
          Effect.succeed({ signedIn: true, label: "Test account" });
        if (!identity.signedIn)
          return yield* Effect.fail(new EngineSignedOut({ message: "Nobody is signed in" }));
        yield* connection.emit({ kind: "identity", ...identity });
        return script.session ? yield* script.session(connection) : {};
      }),
  });
  const changes = yield* Effect.acquireRelease(Queue.unbounded<void>(), Queue.shutdown);
  const entries = yield* Effect.acquireRelease(Queue.unbounded<Entry>(), Queue.shutdown);
  const writes = yield* Effect.acquireRelease(Queue.unbounded<SessionFile>(), Queue.shutdown);
  const shown = new Map<string, Entry>();
  const disk = {
    text: options.written ?? "",
    refusing: false,
    refusingSession: false,
    refusingSessionId: false,
    /** The session file can't be read, as one Matter has no permission for. */
    unreadableSession: false,
    cutShort: false,
    refusingCut: false,
    beforeSession: undefined as ((file: SessionFile) => Promise<void>) | undefined,
    beforeAppend: undefined as ((text: string) => Promise<void>) | undefined,
  };
  const transcript = yield* Transcript.open({
    read: Stream.suspend(() => Stream.fromIterable([disk.text])),
    append: (text) =>
      Effect.tryPromise({
        try: async () => {
          await disk.beforeAppend?.(text);
          if (disk.refusing) throw new Error("ENOSPC: no space left on device");
          if (disk.cutShort) {
            disk.text += text.slice(0, 12);
            throw new Error("ENOSPC: no space left on device");
          }
          disk.text += text;
        },
        catch: (cause) => new TranscriptFileFailure({ cause }),
      }),
    replace: (pieces) =>
      Effect.tryPromise({
        try: async () => {
          disk.text = [...pieces].join("");
        },
        catch: (cause) => new TranscriptFileFailure({ cause }),
      }),
    truncate: (bytes) =>
      Effect.tryPromise({
        try: async () => {
          if (disk.refusingCut) throw new Error("EACCES: permission denied");
          disk.text = Buffer.from(disk.text).subarray(0, bytes).toString();
        },
        catch: (cause) => new TranscriptFileFailure({ cause }),
      }),
  });
  let saved: SessionFile = { origin: { kind: "fresh" }, choices: {}, ...options.saved };
  let sessionTurn: Promise<unknown> = Promise.resolve();
  let access = options.access === null ? undefined : (options.access ?? "own");
  const reported: string[] = [];
  const kept: { id: string; problem?: string }[] = [];
  const logs: string[] = [];
  const setup: Engine = yield* makeEngine({
    shown: { by: "person", version: "1", path: "/usr/local/bin/agent" },
    get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
    engine: options.deps?.engine ?? "claude",
    ...(options.installed === false ? {} : { version: "1.0.0" }),
    install: (progress) =>
      Effect.sync(() => progress({ state: "installing", line: "Downloading" })).pipe(
        Effect.as("1.0.0"),
      ),
    signIn: {
      acceptsCode: true,
      start: options.signIn ?? Effect.die("Unexpected sign-in"),
      ...(options.signInChecks ? { checks: options.signInChecks } : {}),
    },
    identity: script.identity ?? Effect.succeed({ signedIn: true, label: "Test account" }),
    changed: () => {
      Queue.offerUnsafe(changes, undefined);
    },
    reconnect: Effect.suspend(() => session.reconnect()).pipe(Effect.ignore),
    log: (text) => {
      logs.push(text);
    },
  });
  /** The session file is gone: the next read finds none, as a new one. */
  const loseSession = () => {
    saved = { origin: { kind: "fresh" }, choices: {} };
  };
  const connections: SessionView["connection"]["state"][] = [];
  const run = Effect.runSyncWith(yield* Effect.context<never>());
  let current: { view: Effect.Effect<SessionView> } | undefined;
  const session = yield* makeEngineSession({
    engine: "claude",
    transcript,
    driver: engine.driver,
    // One change at a time, each reading what the last wrote, as the file's lane runs them.
    changeSession: (change) => {
      const turn = sessionTurn.then(async () => {
        if (disk.unreadableSession)
          throw fileFailure("session.json", new Error("EACCES: permission denied"));
        const file = change(saved);
        if (file === saved) return saved;
        await disk.beforeSession?.(file);
        if (
          disk.refusingSession ||
          (disk.refusingSessionId && JSON.stringify(file.origin) !== JSON.stringify(saved.origin))
        )
          // As saveSession refuses a full disk.
          throw writeFailure("session.json", new Error("ENOSPC: no space left on device"));
        saved = file;
        Queue.offerUnsafe(writes, file);
        return file;
      });
      sessionTurn = turn.catch(() => {});
      return Effect.tryPromise({
        try: () => turn,
        catch: (error) => {
          if (isCodedFailure(error)) return error;
          throw error;
        },
      });
    },
    installed: () => setup.installed,
    startMode: () => startMode(options.deps?.engine ?? "claude", access),
    attach: (attachments, images) =>
      Effect.sync(() =>
        attachments.map((attachment) => ({
          kind: "text",
          text: `${images && attachment.kind === "image" ? "inline" : "linked"} ${attachment.name}`,
        })),
      ),
    keepImages: () => Effect.succeed([]),
    cwd: "/tmp",
    endpoint: { url: "http://127.0.0.1:1/mcp", token: "t" },
    changed: () => {
      // Each connection state the view passed through, in order.
      const state = current && run(current.view).connection.state;
      if (state && connections.at(-1) !== state) connections.push(state);
      Queue.offerUnsafe(changes, undefined);
      options.onChanged?.();
    },
    entries: (batch) => {
      options.feed?.entries(batch);
      for (const entry of batch) {
        shown.set(entry.id, entry);
        Queue.offerUnsafe(entries, entry);
      }
      // As Matter's feed does: what the journal gains is a change too.
      options.onChanged?.();
    },
    log: (text) => {
      logs.push(text);
    },
    reported: (id) => {
      reported.push(id);
    },
    kept: (id, problem) => {
      options.feed?.settle(id, problem);
      kept.push({ id, ...(problem ? { problem: problem.message } : {}) });
    },
    identified: (identity) => setup.identified(identity),
    skills: () => Effect.succeed([]),
    ...options.deps,
  });
  yield* Effect.addFinalizer(() => session.close("Test ended").pipe(Effect.orDie));
  yield* session.load();
  const of = <K extends Entry["kind"]>(kind: K) =>
    [...shown.values()].filter(
      (entry): entry is Extract<Entry, { kind: K }> => entry.kind === kind,
    );
  // Consume notifications, never time: callbacks can happen before a waiter is
  // installed, so inspect the retained snapshot before taking the next signal.
  const whenEntry = (matches: (entry: Entry) => boolean): Effect.Effect<Entry> =>
    Effect.suspend(() => {
      const found = [...shown.values()].find(matches);
      return found
        ? Effect.succeed(found)
        : Queue.take(entries).pipe(Effect.flatMap(() => whenEntry(matches)));
    });
  const whenView = (matches: (view: SessionView) => boolean): Effect.Effect<SessionView> =>
    Effect.gen(function* () {
      const view = yield* session.view;
      if (matches(view)) return view;
      yield* Queue.take(changes);
      return yield* whenView(matches);
    });
  const whenSaved = (matches: (file: SessionFile) => boolean): Effect.Effect<SessionFile> =>
    Effect.suspend(() =>
      matches(saved)
        ? Effect.succeed(saved)
        : Queue.take(writes).pipe(Effect.flatMap(() => whenSaved(matches))),
    );
  const opened = Queue.take(engine.opened);
  const finish = (connection: Effect.Success<typeof opened>, turn: string) =>
    connection
      .emit({ kind: "turn-ended", turn, end: { outcome: "completed" } })
      .pipe(Effect.andThen(whenEntry((entry) => entry.kind === "turn" && entry.id === turn)));
  current = session;
  return {
    /** Each connection state the view passed through, in order. */
    connections,
    session,
    setup,
    engine,
    transcript,
    disk,
    loseSession,
    saved: () => saved,
    of,
    whenEntry,
    whenView,
    whenSaved,
    reported,
    kept,
    logs,
    writes,
    opened,
    finish,
    choose: (value: AgentAccess) => {
      access = value;
    },
  };
});
