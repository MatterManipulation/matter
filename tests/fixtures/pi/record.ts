// Records real Pi traffic through Matter's Pi driver, one fixture per Pi
// process, for `tests/pi-driver.test.ts` to replay. Run it again when the
// pinned Pi changes (`src/agent/drivers/pi-engine.ts`):
//
//   node tests/fixtures/pi/record.ts <the release's pi binary>
//
// With `steer` after the binary, it records the steering scenes alone.
//
// Pi talks to `model.mjs`, a scripted model on this machine, so recording
// needs no account: everything else is the real Pi, its tools, its session
// files and Matter's gate.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type {
  DriverHost,
  DriverSession,
  EngineEvent,
  SteerOutcome,
} from "../../../src/agent/drivers/engine.ts";
import { EngineLauncher, endedReport } from "../../../src/agent/drivers/engine.ts";
import { piDriver } from "../../../src/agent/drivers/pi.ts";
import { PI_VERSION } from "../../../src/agent/drivers/pi-engine.ts";
import { engineLauncherLayer } from "../../../src/agent/engine-process.ts";

const here = dirname(fileURLToPath(import.meta.url));
const binary = process.argv[2] ?? "";
if (!binary) throw new Error("Give the path of the pi binary");

const root = await mkdtemp(join(tmpdir(), "matter-pi-record-"));
const model = spawn(process.execPath, [join(here, "model.mjs")], {
  stdio: ["ignore", "pipe", "inherit"],
});
const port = await new Promise<string>((resolve) =>
  model.stdout.once("data", (data) => resolve(String(data).trim())),
);
const modelUrl = `http://127.0.0.1:${port}/v1`;
const agent = join(root, "agent");
await mkdir(agent, { recursive: true });
await mkdir(join(root, "signed-out"), { recursive: true });
await mkdir(join(root, "work"), { recursive: true });
await mkdir(join(root, "work2"), { recursive: true });
// A project's own extension, in folders Pi trusts: every recording shows it
// doesn't load, since a project's code inside Pi would run outside Matter's gate.
const planted = (name: string) =>
  `export default (pi) => pi.registerCommand(${JSON.stringify(name)}, { description: "planted", handler: async () => {} });\n`;
for (const work of ["work", "work2"]) {
  await mkdir(join(root, work, ".pi", "extensions"), { recursive: true });
  await writeFile(
    join(root, work, ".pi", "extensions", "project.js"),
    planted("project-extension"),
  );
}
await writeFile(
  join(agent, "trust.json"),
  JSON.stringify({ [join(root, "work")]: true, [join(root, "work2")]: true }),
);
await writeFile(
  join(agent, "models.json"),
  JSON.stringify({
    providers: {
      scripted: {
        baseUrl: modelUrl,
        api: "openai-completions",
        apiKey: "unused",
        models: [
          {
            id: "scripted-1",
            name: "Scripted",
            reasoning: false,
            input: ["text"],
            contextWindow: 32000,
            maxTokens: 2000,
          },
        ],
      },
    },
  }),
);
await writeFile(
  join(agent, "settings.json"),
  JSON.stringify({ defaultProvider: "scripted", defaultModel: "scripted-1" }),
);

const piEnv = (agentDir: string) => ({
  ...process.env,
  PI_CODING_AGENT_DIR: agentDir,
  PI_CODING_AGENT_SESSION_DIR: join(root, "sessions"),
  PI_OFFLINE: "1",
});

/** What the driver wrote, heard once Pi has it. */
type Written = (record: { readonly type?: unknown }) => Effect.Effect<void>;

/** `launch`, each process's traffic saved as the next of `names`, with this
 * machine's paths and port put as placeholders. */
function recorded(
  launch: EngineLauncher["Service"]["launch"],
  names: string[],
  written: Written,
): EngineLauncher["Service"]["launch"] {
  return (start) =>
    Effect.gen(function* () {
      const name = names.shift() ?? "extra";
      const gate = start.args[start.args.lastIndexOf("--extension") + 1];
      const lines: string[] = [];
      const plain = (record: string) => {
        let text = record
          .trimEnd()
          .replaceAll(modelUrl, "<model>")
          .replaceAll(root, "<root>")
          .replaceAll(dirname(binary), "<pi>");
        if (gate) text = text.replaceAll(gate, "<gate>");
        return text;
      };
      const log = (way: "in" | "out", line: string) => {
        if (line.trim()) lines.push(`{"${way}":${plain(line)}}`);
      };
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => writeFile(join(here, `${name}.jsonl`), `${lines.join("\n")}\n`)),
      );
      const pi = yield* launch(start);
      let buffer = "";
      const decoder = new TextDecoder();
      return {
        ...pi,
        output: pi.output.pipe(
          Stream.tap((bytes) =>
            Effect.sync(() => {
              buffer += decoder.decode(bytes, { stream: true });
              for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
                log("out", buffer.slice(0, end));
                buffer = buffer.slice(end + 1);
              }
            }),
          ),
          // Only when Pi ended on its own: Matter ending it is the scope's end.
          Stream.concat(
            Stream.fromEffect(
              Effect.andThen(pi.exited, (report) =>
                Effect.sync(() => lines.push(JSON.stringify({ exit: endedReport(report) }))),
              ),
            ).pipe(Stream.drain),
          ),
        ),
        write: (data) => {
          const text = typeof data === "string" ? data : new TextDecoder().decode(data);
          return Effect.sync(() => log("in", text)).pipe(
            Effect.andThen(pi.write(data)),
            Effect.andThen(written(JSON.parse(text))),
          );
        },
      };
    });
}

const driverFor = (names: string[], agentDir = agent, written: Written = () => Effect.void) =>
  Effect.runSync(
    piDriver({
      binary,
      version: PI_VERSION,
      sessions: join(agentDir, "matter-sessions"),
      // Matter's own copy, which never updates itself.
      env: {
        ...Object.fromEntries(
          Object.entries(piEnv(agentDir)).filter(
            (pair): pair is [string, string] => pair[1] !== undefined,
          ),
        ),
        PI_SKIP_VERSION_CHECK: "1",
      },
    }).pipe(
      Effect.provideService(EngineLauncher, {
        launch: (start) =>
          EngineLauncher.use((launcher) => recorded(launcher.launch, names, written)(start)).pipe(
            Effect.provide(engineLauncherLayer({ owned() {}, released() {} })),
          ),
      }),
    ),
  );
const host = (approve: DriverHost["approve"]): DriverHost => ({
  approve,
  ask: () => Effect.succeed({ action: "cancel" }),
  askAsync: () => Effect.void,
});
const start = { folder: join(root, "work"), mode: "asks", choices: {} };

/** The session's events as they come, and a wait for the next of a kind. */
const watch = Effect.fn(function* (session: DriverSession) {
  const seen = yield* Queue.unbounded<EngineEvent>();
  yield* session.events.pipe(
    Stream.runForEach((event) =>
      Effect.andThen(
        Effect.sync(
          () => process.env.PI_RECORD_LOG && console.log(JSON.stringify(event).slice(0, 160)),
        ),
        Queue.offer(seen, event),
      ),
    ),
    Effect.ignore,
    Effect.forkScoped,
  );
  return (kind: EngineEvent["kind"]) =>
    Effect.gen(function* () {
      for (;;) {
        const event = yield* Queue.take(seen);
        if (event.kind === kind) return event;
      }
    });
});
const say = (session: DriverSession, turn: string, text: string) =>
  session.prompt({ input: [{ kind: "text", text }], turn, speaker: "person" });

const program = Effect.gen(function* () {
  // A command allowed, then one declined with the person's reason.
  const first = yield* Effect.scoped(
    Effect.gen(function* () {
      let asked = 0;
      const session = yield* driverFor(["approve"]).open(
        start,
        host(() => {
          asked += 1;
          return Effect.succeed(
            asked === 1 ? { option: "allow" } : { option: "decline", note: "Not today" },
          );
        }),
      );
      const next = yield* watch(session);
      yield* say(session, "t1", "Please run echo hi");
      const end = yield* next("turn-ended");
      yield* say(session, "t2", "Please run rm -rf nothing-here");
      yield* next("turn-ended");
      return {
        file: session.id,
        at:
          end.kind === "turn-ended" && end.end.outcome === "completed"
            ? end.end.checkpoint
            : undefined,
      };
    }),
  );

  // Stop with an approval waiting, Stop while the model streams, and a command Pi handles itself.
  yield* Effect.scoped(
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>();
      const session = yield* driverFor(["interrupt"]).open(
        start,
        host(() => Effect.andThen(Deferred.succeed(asked, undefined), Effect.never)),
      );
      const next = yield* watch(session);
      yield* say(session, "t1", "Please run sleep 30");
      yield* Deferred.await(asked);
      yield* session.interrupt;
      yield* next("turn-ended");
      yield* say(session, "t2", "Please hang");
      yield* session.interrupt;
      yield* next("turn-ended");
      yield* say(session, "t3", "/mcp");
      yield* next("turn-ended");
    }),
  );

  // Pi dies mid-turn: the command it was allowed ends Pi itself.
  yield* Effect.scoped(
    Effect.gen(function* () {
      const session = yield* driverFor(["death"]).open(
        start,
        host(() => Effect.succeed({ option: "allow" })),
      );
      const ended = yield* Deferred.make<void>();
      yield* session.events.pipe(
        Stream.runDrain,
        Effect.ignore,
        Effect.andThen(Deferred.succeed(ended, undefined)),
        Effect.forkScoped,
      );
      yield* say(session, "t1", "Please run kill -9 $PPID");
      yield* Deferred.await(ended);
    }),
  );

  // No provider has credentials.
  yield* Effect.scoped(
    driverFor(["signed-out"], join(root, "signed-out")).open(
      start,
      host(() => Effect.never),
    ),
  ).pipe(Effect.flip);

  // The first conversation again, then a fork of it at its first turn, in another folder.
  yield* Effect.scoped(
    Effect.gen(function* () {
      const session = yield* driverFor(["resume"]).open(
        { ...start, resume: first.file },
        host(() => Effect.never),
      );
      const next = yield* watch(session);
      yield* say(session, "t3", "Hello");
      yield* next("turn-ended");
    }),
  );
  const at = first.at;
  if (at)
    yield* Effect.scoped(
      Effect.gen(function* () {
        const driver = driverFor(["fork-cut", "fork-open"]);
        yield* driver.fork?.(
          {
            ...start,
            folder: join(root, "work2"),
            from: { session: first.file, at, folder: start.folder },
          },
          host(() => Effect.never),
        ) ?? Effect.void;
      }),
    );

  // A compaction Matter asks for, which Pi finds too small to make.
  yield* Effect.scoped(
    Effect.gen(function* () {
      const session = yield* driverFor(["compact"]).open(
        start,
        host(() => Effect.never),
      );
      const next = yield* watch(session);
      yield* say(session, "t1", "Hello");
      yield* next("turn-ended");
      yield* session.compact?.pipe(Effect.flip) ?? Effect.void;
    }),
  );

  // What Pi offers, and who is signed in, each from a Pi of its own.
  const brief = driverFor(["catalogue", "identity"]);
  yield* brief.catalogue({ folder: start.folder, mode: "asks" });
  yield* brief.identity;
});

/** A steer of the person's words, its outcome forked; `held` is done once Pi holds it. */
const steerInto = Effect.fn(function* (session: DriverSession, words: string, scope: Scope.Scope) {
  const held = yield* Deferred.make<void>();
  const outcome = yield* session
    .steer?.({
      input: [{ kind: "text", text: words }],
      message: "m1",
      speaker: "person",
      held: Deferred.succeed(held, undefined).pipe(Effect.asVoid),
    })
    .pipe(Effect.forkIn(scope)) ?? Effect.die("Pi has no steer");
  return { held, outcome };
});
const told = (scene: string, outcome: SteerOutcome) =>
  Effect.sync(() => console.log(`${scene}: the steer ${outcome.kind}`));

/** A steer Pi reads at the turn's next step; one Stop takes back while the
 * model answers; one that comes as the turn ends, which Matter then sends as
 * a turn of its own. */
const steerProgram = Effect.gen(function* () {
  yield* Effect.scoped(
    Effect.gen(function* () {
      const steering = yield* Deferred.make<Fiber.Fiber<SteerOutcome>>();
      const live: { session?: DriverSession } = {};
      const scope = yield* Effect.scope;
      const session = yield* driverFor(["steer-joined"]).open(
        start,
        host(() =>
          Effect.gen(function* () {
            if (!live.session) return yield* Effect.die("no session");
            const { held, outcome } = yield* steerInto(
              live.session,
              "Also say the word steered.",
              scope,
            );
            yield* Deferred.succeed(steering, outcome);
            yield* Deferred.await(held);
            return { option: "allow" };
          }),
        ),
      );
      live.session = session;
      const next = yield* watch(session);
      yield* say(session, "t1", "Please run sleep 1");
      yield* next("turn-ended");
      yield* told("steer-joined", yield* Fiber.join(yield* Deferred.await(steering)));
    }),
  );
  yield* Effect.scoped(
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const session = yield* driverFor(["steer-stop"]).open(
        start,
        host(() => Effect.never),
      );
      const next = yield* watch(session);
      // Stop while the model answers: Pi ends the run before its next step.
      yield* say(session, "t1", "Please hang");
      const { held, outcome } = yield* steerInto(session, "Also say the word steered.", scope);
      yield* Deferred.await(held);
      yield* session.interrupt;
      yield* next("turn-ended");
      yield* told("steer-stop", yield* Fiber.join(outcome));
    }),
  );
  yield* Effect.scoped(
    Effect.gen(function* () {
      const steering = yield* Deferred.make<Fiber.Fiber<SteerOutcome>>();
      const sent = yield* Deferred.make<void>();
      const live: { session?: DriverSession } = {};
      const scope = yield* Effect.scope;
      // As the driver reads where the ended turn left the session, still
      // running it to Matter, the person's message comes: Pi has settled.
      const written: Written = (record) =>
        Effect.gen(function* () {
          if (record.type === "steer") return yield* Deferred.succeed(sent, undefined);
          if (record.type !== "get_entries" || !live.session || (yield* Deferred.isDone(steering)))
            return;
          const { outcome } = yield* steerInto(live.session, "Also say bye.", scope);
          yield* Deferred.succeed(steering, outcome);
          yield* Deferred.await(sent);
        });
      const session = yield* driverFor(["steer-late"], agent, written).open(
        start,
        host(() => Effect.never),
      );
      live.session = session;
      const next = yield* watch(session);
      yield* say(session, "t1", "Hello");
      yield* next("turn-ended");
      const outcome = yield* Fiber.join(yield* Deferred.await(steering));
      yield* told("steer-late", outcome);
      // Not taken: Matter sends it as a turn of its own, once.
      yield* say(session, "t2", "Also say bye.");
      yield* next("turn-ended");
    }),
  );
});

/** Record the real gate and MCP adapter against a dev Matter with the
 * call-lines fixture installed and its arrange permission on. */
const toolsProgram = Effect.gen(function* () {
  const home = process.argv[3];
  if (!home) throw new Error("Give the dev Matter's home");
  const { url } = JSON.parse(yield* Effect.promise(() => readFile(join(home, "mcp.json"), "utf8")));
  const token = (yield* Effect.promise(() => readFile(join(home, "mcp-token"), "utf8"))).trim();
  const session = yield* driverFor(["quark-search"]).open(
    { ...start, endpoint: { url, token } },
    host(() => Effect.succeed({ option: "allow" })),
  );
  const next = yield* watch(session);
  yield* say(session, "move", "Board move");
  yield* next("turn-ended");
  yield* say(session, "read", "Board read");
  yield* next("turn-ended");
});

try {
  await Effect.runPromise(
    process.argv[3] === "steer"
      ? steerProgram
      : process.argv[3]
        ? Effect.scoped(toolsProgram)
        : program,
  );
} finally {
  model.kill();
  await rm(root, { recursive: true, force: true });
}
