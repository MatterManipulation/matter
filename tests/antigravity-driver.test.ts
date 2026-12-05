import { existsSync, mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import * as References from "effect/References";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { afterAll, expect } from "vitest";
import { antigravityDriver } from "../src/agent/drivers/antigravity.ts";
import type { LimitsWhen } from "../src/agent/drivers/antigravity-limits.ts";
import {
  type ApprovalRequest,
  DEFAULT_CHOICE,
  type DriverSession,
  type Ended,
  type EngineEvent,
  EngineLauncher,
  type SessionStart,
} from "../src/agent/drivers/engine.ts";
import { EXIT_DRAIN } from "../src/agent/drivers/json-rpc.ts";
import { turnFailure } from "../src/agent/engine-failures.ts";
import type { QuotaReading } from "../src/agent/quota.ts";
import { fakeHost } from "./fake-engine.ts";
import {
  answers,
  type Item,
  recordedAgy,
  recording,
  sends,
  tempOf,
  through,
} from "./recorded-agy.ts";

// Every `agy` here is a recording of the real one, `agy` 1.5.15 on
// linux-arm64, signed in, on Gemini 3.8 Flash (`tests/fixtures/antigravity`):
// what it wrote is replayed, and what the driver writes must be what was
// written then. Scenes marked so are recordings changed for what `agy` did
// that no recording holds.

/** Where these tests' `agy`s make their temporary folders, each gone with its launch. */
const TEMPS = join(tmpdir(), `agy-driver-temps-${process.pid}`);
afterAll(() => rm(TEMPS, { recursive: true, force: true }));

/** No limits are read but where a test gives `limits`. */
const driverOn = (
  agy: EngineLauncher["Service"],
  limits: (when: LimitsWhen) => Effect.Effect<QuotaReading | undefined> = () =>
    Effect.succeed(undefined),
) =>
  Effect.runSync(
    antigravityDriver({
      binary: "/agy",
      env: { PATH: "/bin", DISPLAY: ":1" },
      temps: TEMPS,
      brain: join(TEMPS, "brain"),
      limits,
    }).pipe(Effect.provideService(EngineLauncher, agy)),
  );

/** A folder for the test, which the recordings' `<root>` names. */
const folder = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "agy-driver-test-"))),
  (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
);
/** The model every recording chose, Gemini 3.8 Flash, the cheapest then; the
 * cheapest now is Gemini 4 Hydrogen (`tests/fixtures/antigravity/README.md`). */
const CHEAP = { model: "gemini-3.8-flash", thought_level: "low" };
const startIn = (root: string, more: Partial<SessionStart> = {}): SessionStart => ({
  folder: root,
  mode: "asks",
  choices: CHEAP,
  ...more,
});
const say = (session: DriverSession, turn: string, text: string) =>
  session.prompt({ input: [{ kind: "text", text }], turn, speaker: "person" });
/** The session's events up to and including its `count`th turn's end. */
const turnsOf = (session: DriverSession, count = 1) =>
  Effect.gen(function* () {
    let ends = 0;
    const events = yield* session.events.pipe(
      Stream.takeUntil((event) => event.kind === "turn-ended" && ++ends === count),
      Stream.runCollect,
    );
    return [...events];
  }).pipe(Effect.forkScoped);
const ofKind = <K extends EngineEvent["kind"]>(events: readonly EngineEvent[], kind: K) =>
  events.filter((event): event is Extract<EngineEvent, { kind: K }> => event.kind === kind);
const words = (events: readonly EngineEvent[]) =>
  ofKind(events, "text")
    .map((event) => event.delta)
    .join("");
const allow: Pick<ReturnType<typeof fakeHost>, "approve"> = {
  approve: (request) => Effect.succeed({ option: request.options[0]?.id ?? "" }),
};

it.effect("a turn streams its words, reads the context, and ends with what it used", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const agy = recordedAgy(["turn"], { root });
    const session = yield* driverOn(agy).open(startIn(root), fakeHost());
    expect(session).toMatchObject({ id: "4cd34aa7-0476-4af7-88d4-850b2654f443", fresh: true });
    const seen = yield* turnsOf(session);
    yield* say(session, "t1", "Reply with the single word: hi");
    const events = yield* Fiber.join(seen);
    expect(events[0]).toEqual({ kind: "turn-started", turn: "t1" });
    expect(words(events)).toBe("hi");
    expect(ofKind(events, "usage").at(-1)).toEqual({ kind: "usage", used: 8633, size: 1048576 });
    expect(events.at(-1)).toEqual({
      kind: "turn-ended",
      turn: "t1",
      end: {
        outcome: "completed",
        usage: { inputTokens: 8632, outputTokens: 1, totalTokens: 8633 },
      },
    });
    // No checkpoint: Antigravity forks nowhere.
    expect(yield* agy.unmade).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("Usage's limits are read as the conversation opens and again as its turn ends", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const asked: LimitsWhen[] = [];
    const reading: QuotaReading = {
      state: "ok",
      extraUsage: false,
      windows: [
        {
          id: "gemini-5h",
          label: "Gemini 5-hour",
          short: "Gemini 5h",
          scope: "other",
          usedPercent: 40,
        },
      ],
    };
    const session = yield* driverOn(recordedAgy(["turn"], { root }), (when) =>
      Effect.sync(() => asked.push(when)).pipe(Effect.as(reading)),
    ).open(startIn(root), fakeHost());
    let quotas = 0;
    const seen = yield* session.events.pipe(
      Stream.takeUntil((event) => event.kind === "quota" && ++quotas === 2),
      Stream.runCollect,
      Effect.forkScoped,
    );
    yield* say(session, "t1", "Reply with the single word: hi");
    const events = [...(yield* Fiber.join(seen))];
    expect(asked).toEqual(["open", "turn"]);
    expect(ofKind(events, "quota")).toEqual([
      { kind: "quota", reading },
      { kind: "quota", reading },
    ]);
    // The turn's end is told before what is read behind it.
    const ended = events.findIndex((event) => event.kind === "turn-ended");
    expect(events.findLastIndex((event) => event.kind === "quota")).toBeGreaterThan(ended);
  }).pipe(Effect.scoped),
);

it.effect("the catalogue shows the person's choices over agy's own, and its commands", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const session = yield* driverOn(recordedAgy(["turn"], { root })).open(
      startIn(root),
      fakeHost(),
    );
    const seen = yield* turnsOf(session);
    yield* say(session, "t1", "Reply with the single word: hi");
    yield* Fiber.join(seen);
    const catalogue = yield* session.catalogue;
    const [model, thinking] = catalogue.options;
    expect(model).toMatchObject({
      id: "model",
      current: "gemini-3.8-flash",
      default: "gemini-4-neon",
    });
    expect(model?.values.map((each) => each.value)).toContain("gpt-oss-120b-medium");
    // Flash thinks at three levels, and `agy`'s own default was High.
    expect(thinking).toMatchObject({ id: "thought_level", current: "low", default: "high" });
    expect(thinking?.values.map((each) => each.value)).toEqual(["low", "medium", "high"]);
    expect(catalogue.modes.map((mode) => mode.id)).toEqual(["own", "decides", "asks", "read-only"]);
    expect(catalogue.commands.map((command) => command.name)).toContain("compact");
    expect(catalogue.images).toBe(true);
  }).pipe(Effect.scoped),
);

it.effect(
  "an edit, a command and Matter's tool are each asked with what they do, under their calls",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      const endpoint = { url: "http://127.0.0.1:4100/mcp", token: "secret-token" };
      const agy = recordedAgy(["approve"], { root, endpoint: endpoint.url, token: endpoint.token });
      const asked: ApprovalRequest[] = [];
      const session = yield* driverOn(agy).open(
        startIn(root, { endpoint }),
        fakeHost({
          approve: (request) => {
            asked.push(request);
            return allow.approve(request);
          },
        }),
      );
      const seen = yield* turnsOf(session);
      yield* say(
        session,
        "t1",
        "Do these three steps in order, one tool call each: 1) create a file named note.txt containing the word hello; 2) run the shell command `ls`; 3) call the echo tool of the matter MCP server with the text ping. Then reply done.",
      );
      const events = yield* Fiber.join(seen);
      const note = join(root, "note.txt");
      expect(asked).toMatchObject([
        {
          title: "File note.txt",
          toolKind: "edit",
          diffs: [{ path: note, before: null, after: "hello" }],
          options: [
            { id: "allow", name: "Allow", kind: "allow_once" },
            { id: "deny", name: "Deny", kind: "reject_once" },
          ],
        },
        { title: "ls", toolKind: "execute", input: "ls" },
        { server: "matter", mcp: { server: "matter", tool: "echo" }, toolKind: "other" },
      ]);
      expect(asked[0]?.server).toBeUndefined();
      // Each request names its call, which was reported before it.
      const calls = ofKind(events, "tool");
      for (const request of asked) expect(calls.map((call) => call.call)).toContain(request.call);
      const ls = calls.filter((call) => call.call === asked[1]?.call);
      expect(ls.at(-1)?.report).toMatchObject({ status: "completed" });
      expect(ls.at(-1)?.report.output).toContain("note.txt");
      expect(words(events)).toBe("done.");
      expect(yield* agy.unmade).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect.each([
  { by: "Read only", mode: "read-only", answer: { option: "deny", unasked: true as const } },
  { by: "the person", mode: "asks", answer: { option: "deny" } },
])("a turn that says nothing after $by declined its command ends as such", ({ mode, answer }) =>
  Effect.gen(function* () {
    const root = yield* folder;
    const agy = recordedAgy(["readonly"], { root });
    const session = yield* driverOn(agy).open(
      startIn(root, { mode }),
      fakeHost({ approve: () => Effect.succeed(answer) }),
    );
    const seen = yield* turnsOf(session);
    yield* say(session, "t1", "How many files are in this folder? Look; don't guess.");
    const events = yield* Fiber.join(seen);
    expect(words(events)).toBe("");
    expect(ofKind(events, "tool").at(-1)?.report).toMatchObject({
      title: "ls -la",
      status: "failed",
    });
    // Only Matter's Read only, which `agy` can't be told of, is named at the end.
    expect(events.at(-1)).toEqual({
      kind: "turn-ended",
      turn: "t1",
      end: {
        outcome: "completed",
        usage: { inputTokens: 9334, outputTokens: 37, totalTokens: 9371 },
        ...("unasked" in answer ? { declined: "ls -la" } : {}),
      },
    });
    expect(yield* agy.unmade).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("a message sent into a running turn joins it; Stop cancels a turn and its command", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const agy = recordedAgy(["steer"], { root });
    const session = yield* driverOn(agy).open(startIn(root), fakeHost(allow));
    // Each command is reported running, then running again once allowed.
    const runs = [1, 2, 3, 4].map(() => Deferred.makeUnsafe<void>());
    const firstEnded = yield* Deferred.make<void>();
    let running = 0;
    const all: EngineEvent[] = [];
    const reading = yield* session.events.pipe(
      Stream.tap((event) =>
        Effect.gen(function* () {
          all.push(event);
          if (event.kind === "tool" && event.report.status === "in_progress")
            yield* Deferred.succeed(runs[running++] as Deferred.Deferred<void>, undefined);
          if (event.kind === "turn-ended" && event.turn === "t1")
            yield* Deferred.succeed(firstEnded, undefined);
        }),
      ),
      Stream.takeUntil((event) => event.kind === "turn-ended" && event.turn === "t2"),
      Stream.runDrain,
      Effect.forkScoped,
    );
    yield* say(
      session,
      "t1",
      "Run the shell command `sleep 12; echo finished` and then reply with its output.",
    );
    yield* Deferred.await(runs[1] as Deferred.Deferred<void>);
    const outcome = yield* session.steer({
      input: [{ kind: "text", text: "Also end your reply with the word banana." }],
      message: "m2",
      speaker: "person",
    });
    expect(outcome).toEqual({ kind: "joined" });
    yield* Deferred.await(firstEnded);
    yield* say(session, "t2", "Run the shell command `sleep 40` and then reply ok.");
    yield* Deferred.await(runs[3] as Deferred.Deferred<void>);
    yield* session.interrupt;
    yield* Fiber.join(reading);
    const ends = ofKind(all, "turn-ended");
    // One turn for the message and its steer, ending with the steer's answer.
    expect(ends.map(({ turn, end }) => [turn, end.outcome])).toEqual([
      ["t1", "completed"],
      ["t2", "cancelled"],
    ]);
    expect(ends[0]?.end).toMatchObject({ usage: { inputTokens: 4660, totalTokens: 18230 } });
    expect(words(all.slice(0, all.indexOf(ends[0] as EngineEvent)))).toContain("banana");
    // Stop failed the command it ran.
    expect(ofKind(all, "tool").at(-1)?.report).toMatchObject({
      title: "sleep 40",
      status: "failed",
    });
    expect(yield* agy.unmade).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("an attached text file goes as its text, read with nothing asked", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const agy = recordedAgy(["file"], { root });
    const session = yield* driverOn(agy).open(startIn(root, { mode: "read-only" }), fakeHost());
    expect((yield* session.catalogue).files).toBe(true);
    const seen = yield* turnsOf(session);
    const path = `${root}-attachments/a1/notes.txt`;
    yield* session.prompt({
      input: [
        { kind: "text", text: "What is the word in the attached file? One word." },
        {
          kind: "text",
          text: `\n\nAttached file: \`${path}\``,
          holds: { path, text: "The word of the shed is snorvelt.\n" },
        },
      ],
      turn: "t1",
      speaker: "person",
    });
    const events = yield* Fiber.join(seen);
    expect(words(events)).toBe("snorvelt");
    expect(yield* agy.unmade).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("a command agy moves to the background holds its turn", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const agy = recordedAgy(["wake"], { root });
    const session = yield* driverOn(agy).open(startIn(root), fakeHost(allow));
    const seen = yield* turnsOf(session);
    yield* say(
      session,
      "t1",
      "Run the shell command `sleep 15; echo finished` and then reply with its output.",
    );
    const events = yield* Fiber.join(seen);
    // The command finished inside the turn, and the reply after it is the turn's.
    expect(ofKind(events, "tool").at(-1)?.report).toMatchObject({ status: "completed" });
    expect(words(events)).toContain("The command has completed.");
    expect(yield* agy.unmade).toEqual([]);
  }).pipe(Effect.scoped),
);

/** The `turn` recording through its prompt, for a scene of the test's own. */
const prompted = () => through(recording("turn"), sends("session/prompt"));
const SESSION = "4cd34aa7-0476-4af7-88d4-850b2654f443";

it.effect(
  "what agy says with no prompt open is a turn of its own, ended at its next reading (scene)",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      // The `wake` recording's reply after its command, sent once the prompt ended.
      const wake = recording("wake").flatMap((item) =>
        "out" in item && JSON.stringify(item.out).includes("The command has completed.")
          ? [item]
          : [],
      );
      const lastReading = recording("wake").find(
        (item) => "out" in item && JSON.stringify(item.out).includes('"used":9060'),
      ) as Item;
      const retarget = (item: Item): Item =>
        JSON.parse(
          JSON.stringify(item).replaceAll("7be897e3-af04-4ca9-a8d3-22da86aad95f", SESSION),
        ) as Item;
      // A choice made after the turn, so that `agy`'s own words come after its end.
      const turn = recording("turn");
      const choice = turn.find(sends("session/set_config_option")) as {
        in: Record<string, unknown>;
      };
      const chosen = turn.find(answers(4)) as { out: Record<string, unknown> };
      const scene = [
        ...turn,
        { in: { ...choice.in, id: 7 } },
        { out: { ...chosen.out, id: 7 } },
        ...wake.map(retarget),
        retarget(lastReading),
      ];
      const agy = recordedAgy([scene], { root });
      const session = yield* driverOn(agy).open(startIn(root), fakeHost());
      const firstEnded = yield* Deferred.make<void>();
      const events: EngineEvent[] = [];
      const reading = yield* session.events.pipe(
        Stream.tap((event) =>
          Effect.andThen(
            Effect.sync(() => events.push(event)),
            event.kind === "turn-ended" ? Deferred.succeed(firstEnded, undefined) : Effect.void,
          ),
        ),
        Stream.takeUntil((event) => event.kind === "turn-ended" && event.turn !== "t1"),
        Stream.runDrain,
        Effect.forkScoped,
      );
      yield* say(session, "t1", "Reply with the single word: hi");
      yield* Deferred.await(firstEnded);
      yield* session.setOption({ id: "model", value: "gemini-3.8-flash" });
      yield* Fiber.join(reading);
      const second = events.slice(events.findIndex((event) => event.kind === "turn-ended") + 1);
      const started = second.filter((event) => event.kind !== "catalogue")[0];
      expect(started).toMatchObject({ kind: "turn-started", turn: expect.any(String) });
      const ownTurn = started?.kind === "turn-started" ? started.turn : "";
      expect(ownTurn).not.toBe("");
      expect(ownTurn).not.toBe("t1");
      expect(words(second)).toContain("The command has completed.");
      expect(second.at(-1)).toEqual({
        kind: "turn-ended",
        turn: ownTurn,
        end: { outcome: "completed" },
      });
      // Its end, like Matter's turn's, had the launcher look for what `agy` started.
      expect(agy.tracked()).toBe(2);
    }).pipe(Effect.scoped),
);

it.effect(
  "a conversation agy no longer has is gone; one it has resumes with the person's choices again",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      const items = recording("resume");
      const greeting = through(items, answers(2));
      const gone = through(items, answers(3));
      const kept = [...greeting, ...items.slice(gone.length)];
      const agy = recordedAgy([gone, kept], { root });
      const driver = driverOn(agy);
      const missing = yield* driver
        .open(startIn(root, { resume: "00000000-0000-4000-8000-000000000000" }), fakeHost())
        .pipe(Effect.flip);
      expect(missing._tag).toBe("ENGINE_SESSION_GONE");
      // A cold resume runs `agy`'s default model: the saved choices are set again.
      const session = yield* driver.open(startIn(root, { resume: SESSION }), fakeHost());
      expect(session).toMatchObject({ id: SESSION, fresh: false });
      expect((yield* session.catalogue).options[0]).toMatchObject({ current: "gemini-3.8-flash" });
      const compaction = yield* session.events.pipe(
        Stream.filter((event) => event.kind === "compaction"),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* session.compact;
      expect([...(yield* Fiber.join(compaction))]).toEqual([
        { kind: "compaction", turn: null, state: "running", trigger: "manual" },
        { kind: "compaction", turn: null, state: "done", trigger: "manual" },
      ]);
      expect(yield* agy.unmade).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect("what agy offers is read by an agy that runs nothing, without a display", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const agy = recordedAgy(["catalogue", through(recording("catalogue"), answers(2))], { root });
    const driver = driverOn(agy);
    const catalogue = yield* driver.catalogue({ folder: root, mode: "decides" });
    expect(catalogue.mode).toBe("decides");
    expect(catalogue.options[0]).toMatchObject({
      id: "model",
      current: DEFAULT_CHOICE,
      default: "gemini-4-neon",
    });
    // Neon's levels: Extra high among them.
    expect(catalogue.options[1]?.values.map((each) => each.value)).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    expect(yield* driver.identity).toEqual({ signedIn: true });
    for (const launch of agy.launched) {
      expect(launch.args).toEqual(["acp"]);
      expect(launch.env.DISPLAY).toBeUndefined();
      const temp = tempOf(launch);
      expect(temp.startsWith(join(TEMPS, "run-"))).toBe(true);
      // Each launch's own folder, gone with it.
      expect(existsSync(temp)).toBe(false);
    }
    expect(new Set(agy.launched.map(tempOf)).size).toBe(agy.launched.length);
  }).pipe(Effect.scoped),
);

/** The `catalogue` recording with `agy` answering its greeting otherwise. */
const greeted = (change: (item: Item) => Item | undefined) =>
  recording("catalogue").flatMap((item) => {
    const changed = change(item);
    return changed ? [changed] : [];
  });

it.effect("signed out, agy says so, and the conversation offers Matter's own sign-in (scene)", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    // ACP's code for a sign-in needed, as T3 Code reads `agy`'s (antigravityAuthSupport.ts).
    const scene = through(
      greeted((item) =>
        "out" in item && item.out.id === 2
          ? {
              out: {
                jsonrpc: "2.0",
                id: 2,
                error: { code: -32000, message: "Authentication required" },
              },
            }
          : item,
      ),
      answers(2),
    );
    const driver = driverOn(recordedAgy([scene, scene], { root }));
    expect(yield* driver.identity).toEqual({ signedIn: false });
    const failure = yield* driver.open(startIn(root), fakeHost()).pipe(Effect.flip);
    expect(failure._tag).toBe("ENGINE_SIGNED_OUT");
    // Signed out is the setup step's to say (its Sign in), not a terminal's.
    expect(failure.guidance).toBeUndefined();
  }).pipe(Effect.scoped),
);

it.effect("an agy older than 1.5 is refused at its greeting with words to update it (scene)", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const scene = through(
      greeted((item) =>
        "out" in item && item.out.id === 1
          ? (JSON.parse(
              JSON.stringify(item).replace('"version":"1.5.15"', '"version":"1.4.9"'),
            ) as Item)
          : item,
      ),
      answers(1),
    );
    const failure = yield* driverOn(recordedAgy([scene], { root }))
      .open(startIn(root), fakeHost())
      .pipe(Effect.flip);
    expect(failure._tag).toBe("ENGINE_TOO_OLD");
    expect(failure.message).toContain("1.4.9");
    expect(failure.guidance).toContain("Update it");
  }).pipe(Effect.scoped),
);

it.effect("agy ending under a turn fails it as ended, then the events", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const scene: Item[] = [...prompted(), { exit: "it exited with code 1" }];
    const session = yield* driverOn(recordedAgy([scene], { root })).open(startIn(root), fakeHost());
    const all: EngineEvent[] = [];
    const reading = yield* session.events.pipe(
      Stream.runForEach((event) => Effect.sync(() => all.push(event))),
      Effect.flip,
      Effect.forkScoped,
    );
    yield* say(session, "t1", "Reply with the single word: hi");
    const failure = yield* Fiber.join(reading);
    expect(failure._tag).toBe("ENGINE_ENDED");
    expect(ofKind(all, "turn-ended").map((event) => event.end)).toMatchObject([
      { outcome: "failed", ended: true },
    ]);
  }).pipe(Effect.scoped),
);

it.effect(
  "a quick answer is agy's words, from a session with no MCP server at its lowest level",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      const schema = { type: "object", properties: { title: { type: "string" } } };
      const prompt = "Name this conversation";
      const text = `${prompt}\n\nAnswer only JSON matching this JSON Schema, with no Markdown or explanation:\n${JSON.stringify(schema)}`;
      const scene = recording("turn").map((item) =>
        "in" in item && item.in.method === "session/prompt"
          ? {
              in: {
                ...item.in,
                params: { sessionId: SESSION, prompt: [{ type: "text", text }] },
              },
            }
          : item,
      );
      const answer = yield* driverOn(recordedAgy([scene], { root })).generate({
        prompt,
        schema,
        model: "gemini-3.8-flash",
        folder: root,
      });
      expect(answer).toEqual({ kind: "text", text: "hi" });
    }).pipe(Effect.scoped),
);

it.effect(
  "tools agy refuses for a pattern it can't read fail the turn, naming the tool, never as its words",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      const endpoint = { url: "http://127.0.0.1:4100/mcp", token: "<token>" };
      const agy = recordedAgy(["refusal"], { root, endpoint: endpoint.url, token: endpoint.token });
      const session = yield* driverOn(agy).open(startIn(root, { endpoint }), fakeHost());
      const seen = yield* turnsOf(session);
      yield* say(session, "t1", "Reply with the single word: hi");
      const events = yield* Fiber.join(seen);
      expect(words(events)).toBe("");
      const end = ofKind(events, "turn-ended")[0]?.end;
      expect(end).toMatchObject({
        outcome: "failed",
        cause: "toolsRefused",
        tool: { name: "bad", ours: true },
      });
      expect(end?.outcome === "failed" && end.report).toContain("invalid parameter schema");
      expect(yield* agy.unmade).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect("what agy's tools start is looked for as each starts running and as each turn ends", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const plain = recordedAgy(["turn"], { root });
    const quiet = yield* driverOn(plain).open(startIn(root), fakeHost());
    const said = yield* turnsOf(quiet);
    yield* say(quiet, "t1", "Reply with the single word: hi");
    yield* Fiber.join(said);
    // A turn with no call: its end alone.
    expect(plain.tracked()).toBe(1);
    const endpoint = { url: "http://127.0.0.1:4100/mcp", token: "secret-token" };
    const busy = recordedAgy(["approve"], { root, endpoint: endpoint.url, token: endpoint.token });
    const working = yield* driverOn(busy).open(startIn(root, { endpoint }), fakeHost(allow));
    const worked = yield* turnsOf(working);
    yield* say(
      working,
      "t1",
      "Do these three steps in order, one tool call each: 1) create a file named note.txt containing the word hello; 2) run the shell command `ls`; 3) call the echo tool of the matter MCP server with the text ping. Then reply done.",
    );
    yield* Fiber.join(worked);
    // Each of three calls reported running as `agy` began it and again once
    // allowed, then the turn's end.
    expect(busy.tracked()).toBe(7);
  }).pipe(Effect.scoped),
);

it.effect("an Allow always agy offers never reaches the card (scene)", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const endpoint = { url: "http://127.0.0.1:4100/mcp", token: "secret-token" };
    // The recording, with each request offering agy's Always too.
    const scene = recording("approve").map((item): Item => {
      if (!("out" in item) || item.out.method !== "session/request_permission") return item;
      const params = item.out.params as { options: unknown[] };
      return {
        out: {
          ...item.out,
          params: {
            ...params,
            options: [
              ...params.options,
              { optionId: "always", name: "Allow always", kind: "allow_always" },
              { optionId: "never", name: "Deny always", kind: "reject_always" },
            ],
          },
        },
      };
    });
    const asked: ApprovalRequest[] = [];
    const session = yield* driverOn(
      recordedAgy([scene], { root, endpoint: endpoint.url, token: endpoint.token }),
    ).open(
      startIn(root, { endpoint }),
      fakeHost({
        approve: (request) => {
          asked.push(request);
          return allow.approve(request);
        },
      }),
    );
    const seen = yield* turnsOf(session);
    yield* say(
      session,
      "t1",
      "Do these three steps in order, one tool call each: 1) create a file named note.txt containing the word hello; 2) run the shell command `ls`; 3) call the echo tool of the matter MCP server with the text ping. Then reply done.",
    );
    yield* Fiber.join(seen);
    expect(asked).toHaveLength(3);
    for (const request of asked)
      expect(request.options.map((option) => option.kind)).toEqual(["allow_once", "reject_once"]);
  }).pipe(Effect.scoped),
);

it.effect("Antigravity starts no chat from an earlier point", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const failure = yield* driverOn(recordedAgy([], { root }))
      .fork({ ...startIn(root), from: { session: SESSION, at: "x", folder: root } }, fakeHost())
      .pipe(Effect.flip);
    expect(failure._tag).toBe("ENGINE_REFUSED");
  }).pipe(Effect.scoped),
);

it.effect(
  "a refusal stopReason fails the turn as a usage limit rather than a refusal (scene)",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      const scene = recording("turn").map((item): Item => {
        if (!("out" in item)) return item;
        if (item.out.method === "session/update") {
          const params = item.out.params as { update: { sessionUpdate: string } };
          if (params.update.sessionUpdate === "agent_message_chunk")
            return {
              out: {
                ...item.out,
                params: {
                  ...params,
                  update: {
                    sessionUpdate: "agent_message_chunk",
                    content: { type: "text", text: "You have reached your quota for this period." },
                  },
                },
              },
            };
        }
        if ("result" in item.out && item.out.id === 6)
          return { out: { jsonrpc: "2.0", id: 6, result: { stopReason: "refusal" } } };
        return item;
      });
      const agy = recordedAgy([scene], { root });
      const session = yield* driverOn(agy).open(startIn(root), fakeHost());
      const seen = yield* turnsOf(session);
      yield* say(session, "t1", "Reply with the single word: hi");
      const events = yield* Fiber.join(seen);
      const end = ofKind(events, "turn-ended")[0]?.end;
      expect(end).toMatchObject({ outcome: "failed", cause: "usageLimit" });
      expect(end?.outcome === "failed" && end.resetsAt).toBeUndefined();
      expect(end?.outcome === "failed" && turnFailure("antigravity", end)).toBe(
        "Antigravity's usage limit is reached",
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "a native quota or 429 error step behind end_turn fails the turn as usageLimit with its reset time (scene)",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      const conversations = join(root, "conversations");
      mkdirSync(conversations, { recursive: true });
      const dbPath = join(conversations, `${SESSION}.db`);
      const writeErrorStep = (payload: Uint8Array) => {
        const db = new DatabaseSync(dbPath);
        try {
          db.exec(
            "CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB)",
          );
          db.prepare("INSERT INTO steps (step_type, step_payload) VALUES (?, ?)").run(17, payload);
        } finally {
          db.close();
        }
      };
      const errorPayload = Buffer.from(
        "Agent execution terminated due to error.\u0012agent executor error: Error 429, Message: Quota exhausted for test model., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:googleapis.com metadata:map[quotaResetDelay:3600s quotaResetTimeStamp:2026-11-09T01:05:00Z] reason:QUOTA_EXHAUSTED]]",
      );
      const scene = recording("turn");
      const base = recordedAgy([scene], { root });
      const agy: EngineLauncher["Service"] = {
        launch: (spec) =>
          Effect.map(base.launch(spec), (launched) => ({
            ...launched,
            write: (data) => {
              const text = typeof data === "string" ? data : new TextDecoder().decode(data);
              if (text.includes('"session/prompt"')) writeErrorStep(errorPayload);
              return launched.write(data);
            },
          })),
      };
      const driver = yield* antigravityDriver({
        binary: "/agy",
        env: { PATH: "/bin", DISPLAY: ":1" },
        temps: TEMPS,
        brain: join(root, "brain"),
        limits: () => Effect.succeed(undefined),
      }).pipe(Effect.provideService(EngineLauncher, agy));
      const session = yield* driver.open(startIn(root), fakeHost());
      const seen = yield* turnsOf(session);
      yield* say(session, "t1", "Reply with the single word: hi");
      const events = yield* Fiber.join(seen);
      const end = ofKind(events, "turn-ended")[0]?.end;
      expect(end).toMatchObject({
        outcome: "failed",
        cause: "usageLimit",
        resetsAt: Date.parse("2026-11-09T01:05:00Z"),
      });
      expect(end?.outcome === "failed" && turnFailure("antigravity", end)).toBe(
        "Antigravity's usage limit is reached",
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "agy killed while stdout stays open still fails the turn as ended after the bounded drain (scene)",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      const killed = yield* Deferred.make<Ended>();
      const base = recordedAgy([prompted()], { root });
      const agy: EngineLauncher["Service"] = {
        launch: (spec) =>
          Effect.map(base.launch(spec), (launched) => ({
            ...launched,
            exited: Deferred.await(killed),
          })),
      };
      const session = yield* driverOn(agy).open(startIn(root), fakeHost());
      const all: EngineEvent[] = [];
      const reading = yield* session.events.pipe(
        Stream.runForEach((event) => Effect.sync(() => all.push(event))),
        Effect.flip,
        Effect.forkScoped,
      );
      yield* say(session, "t1", "Reply with the single word: hi");
      yield* Deferred.succeed(killed, { code: null, signal: "SIGKILL" });
      yield* TestClock.adjust(EXIT_DRAIN);
      const failure = yield* Fiber.join(reading);
      expect(failure._tag).toBe("ENGINE_ENDED");
      expect(ofKind(all, "turn-ended").map((event) => event.end)).toEqual([
        { outcome: "failed", ended: true, report: "it was ended by SIGKILL" },
      ]);
    }).pipe(Effect.scoped),
);

it.effect("a quick answer stopped by refusal reports a usage limit (scene)", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const schema = { type: "object", properties: { title: { type: "string" } } };
    const prompt = "Name this conversation";
    const text = `${prompt}\n\nAnswer only JSON matching this JSON Schema, with no Markdown or explanation:\n${JSON.stringify(schema)}`;
    const scene = recording("turn").map((item): Item => {
      if ("in" in item && item.in.method === "session/prompt")
        return {
          in: {
            ...item.in,
            params: { sessionId: SESSION, prompt: [{ type: "text", text }] },
          },
        };
      if ("out" in item && "result" in item.out && item.out.id === 6)
        return { out: { jsonrpc: "2.0", id: 6, result: { stopReason: "refusal" } } };
      return item;
    });
    const answer = yield* driverOn(recordedAgy([scene], { root })).generate({
      prompt,
      schema,
      model: "gemini-3.8-flash",
      folder: root,
    });
    expect(answer).toEqual({ kind: "limit" });
  }).pipe(Effect.scoped),
);

it.effect(
  "a signed-out JSON-RPC error in reply to session/prompt fails as signedOut and publishes identity (scene)",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      const scene: Item[] = [
        ...prompted(),
        {
          out: {
            jsonrpc: "2.0",
            id: 6,
            error: { code: -32000, message: "Authentication required" },
          },
        },
      ];
      const agy = recordedAgy([scene], { root });
      const session = yield* driverOn(agy).open(startIn(root), fakeHost());
      const seen = yield* turnsOf(session);
      yield* say(session, "t1", "Reply with the single word: hi");
      const events = yield* Fiber.join(seen);
      expect(ofKind(events, "identity")).toEqual([{ kind: "identity", signedIn: false }]);
      const end = ofKind(events, "turn-ended")[0]?.end;
      expect(end).toMatchObject({
        outcome: "failed",
        cause: "signedOut",
        report: "session/prompt: Authentication required",
      });
      expect(end?.outcome === "failed" && turnFailure("antigravity", end)).toBe(
        "Antigravity needs you to sign in again. Sign in to Antigravity, or pick another agent",
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "a valid session/prompt reply with an unreadable result fails the turn while the peer stays open (scene)",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      const full = recording("turn");
      const promptLine = full.find(sends("session/prompt")) as { in: Record<string, unknown> };
      const afterPrompt = full.slice(full.findIndex(sends("session/prompt")) + 1);
      const secondReply = afterPrompt.map(
        (item): Item =>
          "out" in item && item.out.id === 6 ? { out: { ...item.out, id: 7 } } : item,
      );
      const scene: Item[] = [
        ...prompted(),
        { out: { jsonrpc: "2.0", id: 6, result: {} } },
        { in: { ...promptLine.in, id: 7 } },
        ...secondReply,
      ];
      const agy = recordedAgy([scene], { root });
      const session = yield* driverOn(agy).open(startIn(root), fakeHost());
      const seen = yield* turnsOf(session, 2);
      yield* say(session, "t1", "Reply with the single word: hi");
      yield* say(session, "t2", "Reply with the single word: hi");
      const events = yield* Fiber.join(seen);
      const ends = ofKind(events, "turn-ended");
      expect(ends[0]).toEqual({
        kind: "turn-ended",
        turn: "t1",
        end: { outcome: "failed", report: "session/prompt answered in a shape Matter can't read" },
      });
      expect(ends[1]).toMatchObject({
        kind: "turn-ended",
        turn: "t2",
        end: { outcome: "completed" },
      });
      expect(words(events)).toBe("hi");
      expect(yield* agy.unmade).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect(
  "a late agent_thought_chunk with no turn open is logged at debug and dropped without reopening a turn (scene)",
  () => {
    const logged: { level: string; message: string }[] = [];
    return Effect.gen(function* () {
      const root = yield* folder;
      const full = recording("turn");
      const choice = full.find(sends("session/set_config_option")) as {
        in: Record<string, unknown>;
      };
      const chosen = full.find(answers(4)) as { out: Record<string, unknown> };
      const promptLine = full.find(sends("session/prompt")) as { in: Record<string, unknown> };
      const afterPrompt = full.slice(full.findIndex(sends("session/prompt")) + 1);
      const secondReply = afterPrompt.map(
        (item): Item =>
          "out" in item && item.out.id === 6 ? { out: { ...item.out, id: 8 } } : item,
      );
      const lateThought: Item = {
        out: {
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: SESSION,
            update: {
              sessionUpdate: "agent_thought_chunk",
              content: { type: "text", text: "late stray thought" },
            },
          },
        },
      };
      const scene: Item[] = [
        ...full,
        { in: { ...choice.in, id: 7 } },
        lateThought,
        { out: { ...chosen.out, id: 7 } },
        { in: { ...promptLine.in, id: 8 } },
        ...secondReply,
      ];
      const agy = recordedAgy([scene], { root });
      const session = yield* driverOn(agy).open(startIn(root), fakeHost());
      const firstEnded = yield* Deferred.make<void>();
      const events: EngineEvent[] = [];
      let ends = 0;
      const reading = yield* session.events.pipe(
        Stream.tap((event) =>
          Effect.andThen(
            Effect.sync(() => events.push(event)),
            event.kind === "turn-ended" && event.turn === "t1"
              ? Deferred.succeed(firstEnded, undefined)
              : Effect.void,
          ),
        ),
        Stream.takeUntil((event) => event.kind === "turn-ended" && ++ends === 2),
        Stream.runDrain,
        Effect.forkScoped,
      );
      yield* say(session, "t1", "Reply with the single word: hi");
      yield* Deferred.await(firstEnded);
      yield* session.setOption({ id: "model", value: "gemini-3.8-flash" });
      yield* say(session, "t2", "Reply with the single word: hi");
      yield* Fiber.join(reading);
      expect(ofKind(events, "turn-started").map((event) => event.turn)).toEqual(["t1", "t2"]);
      expect(ofKind(events, "thought")).toEqual([]);
      expect(
        logged.some(
          (entry) =>
            entry.level === "Debug" && entry.message.includes("agent_thought_chunk with no turn"),
        ),
      ).toBe(true);
      expect(yield* agy.unmade).toEqual([]);
    }).pipe(
      Effect.scoped,
      Effect.provideService(References.MinimumLogLevel, "Debug"),
      Effect.provide(
        Logger.layer([
          Logger.make(({ logLevel, message }) => {
            logged.push({ level: logLevel, message: String(message) });
          }),
        ]),
      ),
    );
  },
);
