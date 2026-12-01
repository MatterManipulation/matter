import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect } from "vitest";
import { type EngineDriver, EngineLauncher } from "../src/agent/drivers/engine.ts";
import { driverFromServer } from "../src/agent/drivers/opencode.ts";
import { piDriver } from "../src/agent/drivers/pi.ts";
import { makeEngineSession, type SessionFile } from "../src/agent/engine-session.ts";
import { engineSpec } from "../src/agent/engines.ts";
import { checked } from "../src/home/file.ts";
import { type Entry, Transcript } from "../src/home/transcript.ts";
import { fixture, replay } from "./opencode-replay.ts";
import { recordedPi } from "./recorded-pi.ts";

const folder = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "engine-runtime-"))),
  (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
);
const endpoint = { url: "http://127.0.0.1:9/mcp", token: "test-token" };

/** The runtime owns a recorded driver's turn, including its approvals and durable end. */
const scenario = Effect.fn("EngineRuntimeTest.scenario")(function* (
  driver: EngineDriver,
  text: string,
  choices: Record<string, string> = {},
  mode = engineSpec(driver.engine).modes.asks,
) {
  const changed = yield* Queue.unbounded<void>();
  const ended = yield* Queue.bounded<Extract<Entry, { kind: "turn" }>>(1);
  const transcript = yield* Transcript.open({
    read: Stream.empty,
    append: () => Effect.sync(() => {}),
    replace: () => Effect.sync(() => {}),
    truncate: () => Effect.sync(() => {}),
  });
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      transcript.subscribe((entry) => {
        if (entry.kind === "turn") Queue.offerUnsafe(ended, entry);
      }),
    ),
    (unsubscribe) => Effect.sync(unsubscribe),
  );
  let saved: SessionFile = { origin: { kind: "fresh" }, choices, mode };
  const session = yield* makeEngineSession({
    engine: driver.engine,
    driver,
    transcript,
    changeSession: (change) =>
      checked(() => {
        saved = change(saved);
        return saved;
      }),
    installed: () => true,
    startMode: () => mode,
    cwd: "/work",
    endpoint,
    attach: () => Effect.succeed([]),
    keepImages: () => Effect.succeed([]),
    skills: () => Effect.succeed([]),
    changed: () => {
      Queue.offerUnsafe(changed, undefined);
    },
    entries() {},
    kept() {},
    reported() {},
    identified: () => Effect.void,
    log() {},
  });
  yield* Effect.forever(
    Queue.take(changed).pipe(
      Effect.andThen(
        Effect.gen(function* () {
          for (const approval of (yield* session.view).approvals) {
            const allow = approval.options.find((each) => each.kind === "allow_once");
            if (allow) yield* session.answer(approval.id, allow.id);
          }
        }),
      ),
    ),
  ).pipe(Effect.forkScoped);
  yield* session.send({ id: "person-message", text });
  const turn = yield* Queue.take(ended);
  expect(turn.outcome).toBe("completed");
  expect(transcript.get("person-message")).toMatchObject({ delivery: { state: "accepted" } });
  expect((yield* session.view).engine).toBe(driver.engine);
  expect(saved.origin.kind).toBe("resume");
  expect(transcript.list().some((entry) => entry.kind === "agent")).toBe(true);
  yield* session.close("Test ended");
});

it.effect("OpenCode opens, prompts and ends through Matter's runtime on recorded traffic", () =>
  Effect.gen(function* () {
    const recorded = yield* replay(["approve"]);
    const driver = yield* driverFromServer.pipe(Effect.provide(recorded.layer));
    const prompt = fixture("approve").find(
      (entry) => "http" in entry && entry.http.path.endsWith("/prompt"),
    );
    if (!prompt || !("http" in prompt)) throw new Error("The fixture needs a prompt");
    yield* scenario(driver, (prompt.http.sent as { text: string }).text, {
      model: "opencode/deepseek-v4.1-flash-free",
      effort: "low",
    });
    expect(yield* recorded.unmade).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("Pi opens, prompts and ends through Matter's runtime on recorded traffic", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const driver = yield* piDriver({
      binary: "/pi",
      version: "1.5.0",
      env: {},
      sessions: "/sessions",
    }).pipe(Effect.provideService(EngineLauncher, recordedPi(["approve"], { root })));
    yield* scenario(driver, "Please run echo hi");
  }).pipe(Effect.scoped),
);
