import { mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import * as Stream from "effect/Stream";
import { describe, expect, test } from "vitest";
import { antigravityDriver } from "../src/agent/drivers/antigravity.ts";
import {
  type AgyTurns,
  begin,
  childrenEnded,
  ended,
  NO_TURN,
  step,
} from "../src/agent/drivers/antigravity-turns.ts";
import { type EngineEvent, EngineLauncher } from "../src/agent/drivers/engine.ts";
import { fakeHost } from "./fake-engine.ts";
import { type Item, recordedAgy, recording, sends } from "./recorded-agy.ts";

// The real `agy` running subagents, replayed beside its own records of them
// (`tests/fixtures/antigravity/README.md`).

const BRAIN = JSON.parse(
  readFileSync(join(import.meta.dirname, "fixtures", "antigravity", "brain.json"), "utf8"),
) as Record<string, Record<string, object>>;
const ROOT = "feb52151-b653-4fee-99cb-58377a320e6b";
const ALDER = {
  call: "t1/call_12290811528834677005",
  child: "5a5d5ff7-9392-4d13-8cb5-68c91f9febba",
};
const BIRCH = {
  call: "t1/call_12290811528834678186",
  child: "63f4fbd6-27df-427d-9a0f-230235bdd219",
};
/** A report to the conversation, in its own inbox. */
const isReport = (path: string) => path.startsWith(`${ROOT}/.system_generated/messages/`);

const base = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "agy-subagents-test-"))),
  (folder) => Effect.promise(() => rm(folder, { recursive: true, force: true })),
);
/** `agy`'s records of the recording `name`, those `which` takes, in `brain`. */
const write = (brain: string, name: string, which: (path: string) => boolean) => {
  for (const [path, record] of Object.entries(BRAIN[name] ?? {})) {
    if (!which(path)) continue;
    mkdirSync(dirname(join(brain, path)), { recursive: true });
    writeFileSync(join(brain, path), JSON.stringify(record));
  }
};
/** The recording's one turn, each ask allowed: `approving` is told how many
 * came, and with `stop`, Stop is pressed once a command runs. */
const played = Effect.fnUntraced(function* (
  name: string | Item[],
  brain: string,
  root: string,
  { approving, stop }: { approving?: (count: number) => void; stop?: true } = {},
) {
  const scene = typeof name === "string" ? recording(name) : name;
  const agy = recordedAgy([scene], { root });
  const driver = yield* antigravityDriver({
    binary: "/agy",
    env: { PATH: "/bin" },
    temps: join(root, "temps"),
    brain,
    limits: () => Effect.succeed(undefined),
  }).pipe(Effect.provideService(EngineLauncher, agy));
  let asks = 0;
  const working = yield* Deferred.make<void>();
  const session = yield* driver.open(
    { folder: root, mode: "asks", choices: { model: "gemini-3.8-flash", thought_level: "low" } },
    fakeHost({
      approve: (request) =>
        Effect.suspend(() => {
          approving?.(++asks);
          return Effect.succeed({ option: request.options[0]?.id ?? "" });
        }),
    }),
  );
  const seen = yield* session.events.pipe(
    Stream.tap((event) =>
      event.kind === "tool" &&
      event.report.toolKind === "execute" &&
      event.report.status === "in_progress"
        ? Deferred.succeed(working, undefined)
        : Effect.void,
    ),
    Stream.takeUntil((event) => event.kind === "turn-ended"),
    Stream.runCollect,
    Effect.forkScoped,
  );
  const prompt = scene.find(sends("session/prompt")) as {
    in: { params: { prompt: { text: string }[] } };
  };
  yield* session.prompt({
    input: [{ kind: "text", text: prompt.in.params.prompt[0]?.text ?? "" }],
    turn: "t1",
    speaker: "person",
  });
  if (stop) yield* Effect.andThen(Deferred.await(working), session.interrupt);
  const events = [...(yield* Fiber.join(seen))];
  expect(yield* agy.unmade).toEqual([]);
  return events;
});
const subagents = (events: readonly EngineEvent[]) =>
  events.filter((event) => event.kind === "subagent");
/** The commands the events report, each once, and whose each is. */
const commands = (events: readonly EngineEvent[]) =>
  new Map(
    events.flatMap((event) =>
      event.kind === "tool" && event.report.toolKind === "execute"
        ? [[event.report.title, event.parent] as const]
        : [],
    ),
  );
const running = (call: string, description: string) => ({
  kind: "subagent",
  call,
  state: "running",
  description,
  runs: { engine: "antigravity" },
});

it.effect("each subagent is its call's row: its name, its work inside, its report at its end", () =>
  Effect.gen(function* () {
    const root = yield* base;
    const brain = join(root, "brain");
    write(brain, "subagents", (path) => !isReport(path));
    const events = yield* played("subagents", brain, root, {
      approving: (count) => {
        if (count === 2) write(brain, "subagents", isReport);
      },
    });
    // Birch asked before Alder, whose call came first.
    expect([...commands(events)]).toEqual([
      ["sleep 8; echo birch", BIRCH.call],
      ["sleep 3; echo alder", ALDER.call],
    ]);
    expect(subagents(events)).toEqual([
      running(ALDER.call, "Alder"),
      running(BIRCH.call, "Birch"),
      { kind: "subagent", call: ALDER.call, state: "done", report: "alder" },
      { kind: "subagent", call: BIRCH.call, state: "done", report: "birch" },
    ]);
  }).pipe(Effect.scoped),
);

it.effect("the steps agy says are the plan, and no call beside it", () =>
  Effect.gen(function* () {
    const root = yield* base;
    const events = yield* played("subagents", join(root, "brain"), root);
    expect(events.filter((event) => event.kind === "plan")).toEqual([
      {
        kind: "plan",
        turn: "t1",
        steps: [
          { content: "Launch", status: "in_progress" },
          { content: "Report", status: "pending" },
        ],
      },
      {
        kind: "plan",
        turn: "t1",
        steps: [
          { content: "Launch", status: "completed" },
          { content: "Report", status: "completed" },
        ],
      },
    ]);
    expect(
      events.some((event) => event.kind === "tool" && event.report.title?.includes("update_steps")),
    ).toBe(false);
  }).pipe(Effect.scoped),
);

it.effect("a subagent its agent killed reads stopped, though the turn completed", () =>
  Effect.gen(function* () {
    const root = yield* base;
    const brain = join(root, "brain");
    write(brain, "subagent-kill", () => true);
    const events = yield* played("subagent-kill", brain, root);
    expect(subagents(events).map(({ state }) => state)).toEqual(["running", "stopped"]);
    expect(events.at(-1)).toMatchObject({ end: { outcome: "completed" } });
  }).pipe(Effect.scoped),
);

it.effect("Stop ends the subagents with the turn", () =>
  Effect.gen(function* () {
    const root = yield* base;
    const events = yield* played("subagent-stop", join(root, "brain"), root, { stop: true });
    expect(subagents(events).map(({ state }) => state)).toEqual(["running", "stopped"]);
    expect(events.at(-1)).toMatchObject({ end: { outcome: "cancelled" } });
  }).pipe(Effect.scoped),
);

const unread: Record<string, (brain: string) => void> = {
  "are missing": () => {},
  "have another shape": (brain) => {
    for (const [path, record] of Object.entries(BRAIN.subagents ?? {})) {
      mkdirSync(dirname(join(brain, path)), { recursive: true });
      writeFileSync(join(brain, path), JSON.stringify({ version: 2, body: record }));
    }
  },
  "are behind a link": (brain) => {
    write(brain, "subagents", () => true);
    for (const id of [ROOT, ALDER.child, BIRCH.child]) {
      renameSync(join(brain, id), join(brain, `moved-${id}`));
      symlinkSync(join(brain, `moved-${id}`), join(brain, id), "junction");
    }
  },
  "don't list them as this conversation's": (brain) =>
    write(brain, "subagents", (path) => !path.includes("/subagents/")),
};
for (const [how, make] of Object.entries(unread))
  it.effect(`subagents whose records ${how} end with their turn, said once in the log`, () => {
    const logged: string[] = [];
    return Effect.gen(function* () {
      const root = yield* base;
      const brain = join(root, "brain");
      mkdirSync(brain);
      make(brain);
      const events = yield* played("subagents", brain, root);
      expect([...commands(events).values()]).toEqual([undefined, undefined]);
      expect(subagents(events)).toEqual([
        running(ALDER.call, "Alder"),
        running(BIRCH.call, "Birch"),
        { kind: "subagent", call: ALDER.call, state: "done" },
        { kind: "subagent", call: BIRCH.call, state: "done" },
      ]);
      const said = logged.filter((line) => line.includes("records"));
      expect(said).toHaveLength(1);
      expect(logged.join("\n")).not.toMatch(/alder|birch|[0-9a-f]{8}-/i);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Logger.layer([Logger.make(({ message }) => void logged.push(String(message)))]),
      ),
    );
  });

it.effect(
  "a missed launch is looked for again at the child's next call and at its turn's end, not on the same call's updates",
  () =>
    Effect.gen(function* () {
      const root = yield* base;
      // 1. Records arrive after Birch's first tool_call missed (before its updates and end):
      // same call's updates stay unparented, while the turn's end finds Birch and reports it.
      const brain1 = join(root, "brain-end");
      const endEvents = yield* played("subagents", brain1, root, {
        approving: (count) => {
          if (count === 1) write(brain1, "subagents", (path) => !isReport(path));
          if (count === 2) write(brain1, "subagents", isReport);
        },
      });
      expect([...commands(endEvents)]).toEqual([
        ["sleep 8; echo birch", undefined],
        ["sleep 3; echo alder", ALDER.call],
      ]);
      expect(subagents(endEvents)).toEqual([
        running(ALDER.call, "Alder"),
        running(BIRCH.call, "Birch"),
        { kind: "subagent", call: ALDER.call, state: "done", report: "alder" },
        { kind: "subagent", call: BIRCH.call, state: "done", report: "birch" },
      ]);

      // 2. A second call from Birch after records arrive is looked up and parented under Birch.
      const brain2 = join(root, "brain-next");
      const baseScene = recording("subagents");
      const afterBirch =
        baseScene.findIndex(
          (item) =>
            "out" in item &&
            JSON.stringify(item.out).includes(`${BIRCH.child}:call_17334564436268230412`) &&
            JSON.stringify(item.out).includes('"completed"'),
        ) + 1;
      const secondCall: Item = {
        out: {
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: ROOT,
            update: {
              sessionUpdate: "tool_call",
              toolCallId: `${BIRCH.child}:call_second`,
              name: "run_command",
              status: "completed",
              kind: "execute",
              title: "echo birch-2",
              rawInput: { CommandLine: "echo birch-2" },
            },
          },
        },
      };
      const scene = [...baseScene.slice(0, afterBirch), secondCall, ...baseScene.slice(afterBirch)];
      const nextEvents = yield* played(scene, brain2, root, {
        approving: (count) => {
          if (count === 1) write(brain2, "subagents", (path) => !isReport(path));
          if (count === 2) write(brain2, "subagents", isReport);
        },
      });
      expect([...commands(nextEvents)]).toEqual([
        ["sleep 8; echo birch", undefined],
        ["sleep 3; echo alder", ALDER.call],
        ["echo birch-2", BIRCH.call],
      ]);
    }).pipe(Effect.scoped),
);

describe("a subagent past its first report", () => {
  const CHILD = "a1";
  const call = (id: string, name: string, rawInput: unknown) =>
    ({
      sessionUpdate: "tool_call",
      toolCallId: id,
      name,
      status: "in_progress",
      rawInput,
    }) as const;
  const launched: AgyTurns = {
    ...step(begin(NO_TURN, "t1").turns, call("call_1", "invoke_subagent", { Role: "Alder" }), "/w")
      .turns,
    children: new Map([[CHILD, "call_1"]]),
  };
  const heard = (reports: number) => [{ child: CHILD, reports, report: `report ${reports}` }];

  test("works again in a later turn on the same row, until its next report", () => {
    const first = childrenEnded(launched, heard(1));
    expect(first.events).toMatchObject([{ call: "t1/call_1", state: "done", report: "report 1" }]);
    const over = ended(first.turns, { outcome: "completed" });
    expect(subagents(over.events)).toEqual([]);
    const again = step(
      begin(over.turns, "t2").turns,
      call(`${CHILD}:call_2`, "read_file", {}),
      "/w",
    );
    expect(again.events).toMatchObject([
      { kind: "subagent", call: "t1/call_1", state: "running", started: true },
      { kind: "tool", turn: "t2", parent: "t1/call_1" },
    ]);
    // The report it ended with before is no new end.
    expect(childrenEnded(again.turns, heard(1)).events).toEqual([]);
    expect(childrenEnded(again.turns, heard(2)).events).toMatchObject([
      { call: "t1/call_1", state: "done", report: "report 2" },
    ]);
  });

  test("goes on past the end of a turn of agy's own", () => {
    const own = begin({ ...launched, turn: null }).turns;
    expect(subagents(ended(own, { outcome: "completed" }).events)).toEqual([]);
    expect(subagents(ended(own, { outcome: "cancelled" }).events)).toMatchObject([
      { state: "stopped" },
    ]);
  });
});
