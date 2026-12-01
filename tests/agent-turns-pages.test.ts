import * as Effect from "effect/Effect";
import { expect } from "vitest";
import { queuedEntry } from "../src/agent/turns.ts";
import { invalidEntry } from "../src/home/transcript.ts";
import { cardShowing } from "../src/sdk/cards.ts";
import {
  acknowledged,
  chart,
  connection,
  conversation,
  done,
  place,
  test,
  text,
  tool,
  turnOf,
  turnsOf,
  wait,
} from "./agent-turns-harness.ts";

/** The tool the chart cards are a call of, as main names it. */
const chartTool = {
  owner: { id: "graph", title: "Graph" },
  tool: "matter_graph_chart",
  turn: null,
};

test("a plan is the turn's checklist, replaced whole as the engine updates it", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "do three things" }, place)));
    const plan = (statuses: ("pending" | "in_progress" | "completed")[]) =>
      turns.update(
        {
          kind: "plan",
          turn: "running",
          steps: statuses.map((status, index) => ({ content: `step ${index + 1}`, status })),
        },
        port,
      );
    yield* wait(plan(["in_progress", "pending"]));
    const [first] = chat.of("plan");
    yield* wait(plan(["completed", "in_progress"]));
    const plans = chat.of("plan");
    expect(plans).toHaveLength(1);
    expect(plans[0]?.steps.map((step) => step.status)).toEqual(["completed", "in_progress"]);
    // It keeps when it first appeared.
    expect(plans[0]?.at).toBe(first?.at);
  }));

test("a plan the engine proposes is kept open for the person, under its turn", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "plan it" }, place)));
    yield* wait(
      turns.update({ kind: "proposal", turn: "running", id: "plan-1", text: "1. Bump" }, port),
    );
    const [message] = chat.of("user");
    expect(chat.of("proposal")).toMatchObject([
      { text: "1. Bump", state: "open", turn: turnOf(message), engine: "claude" },
    ]);
  }));

test("a page the agent shows is in its running turn where it called for it, and its words go on below it", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "chart it" }, place)));
    yield* wait(turns.update(text("Here it is"), port));
    expect(yield* wait(turns.page({ title: "Sales", html: "<p>Chart</p>", height: 240 }))).toBe(
      true,
    );
    yield* wait(turns.update(text(", drawn."), port));
    const [message] = chat.of("user");
    expect(chat.of("page")).toMatchObject([
      {
        title: "Sales",
        html: "<p>Chart</p>",
        height: 240,
        turn: turnOf(message),
        engine: "claude",
      },
    ]);
    expect([...chat.entries.values()].map((entry) => entry.kind)).toEqual([
      "user",
      "start",
      "agent",
      "page",
      "agent",
    ]);
    expect(chat.of("agent").map((entry) => entry.text)).toEqual(["Here it is", ", drawn."]);
  }));

test("a page outside any turn is the conversation's own, and one it can't write says so", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const turns = turnsOf(chat.sink, "s1", "claude");
    expect(yield* wait(turns.page({ html: "<p>Chart</p>", height: 240 }))).toBe(true);
    expect(chat.of("page")).toMatchObject([{ turn: null }]);
    chat.disk.failing = true;
    expect(yield* wait(turns.page({ html: "<p>Again</p>", height: 240 }))).toBe(false);
    expect(chat.of("page")).toHaveLength(1);
  }));

test("a compaction is one record from its start to its end, with only the counts the engine gave", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, state } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(
      turns.update(
        { kind: "compaction", turn: null, state: "running", trigger: "manual", before: 182_000 },
        port,
      ),
    );
    yield* wait(turns.update({ kind: "compaction", turn: null, state: "done" }, port));
    expect(chat.of("compaction")).toEqual([
      expect.objectContaining({ state: "done", trigger: "manual", before: 182_000 }),
    ]);
    expect(chat.of("compaction")[0]).not.toHaveProperty("after");
    // One the engine never finishes fails as its session ends.
    yield* wait(turns.update({ kind: "compaction", turn: null, state: "running" }, port));
    state.ended = true;
    yield* wait(turns.connectionEnded("Reconnected"));
    expect(chat.of("compaction").map((entry) => entry.state)).toEqual(["done", "failed"]);
  }));

test("a newer plan replaces one still open, which reads as refined", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "plan it" }, place)));
    yield* wait(
      turns.update({ kind: "proposal", turn: "running", id: "plan-1", text: "1. Bump" }, port),
    );
    yield* wait(
      turns.update({ kind: "proposal", turn: "running", id: "plan-2", text: "1. Pin" }, port),
    );
    expect(chat.of("proposal").map((entry) => [entry.text, entry.state])).toEqual([
      ["1. Bump", "refined"],
      ["1. Pin", "open"],
    ]);
  }));

test("a plan left open from before a restart reads as refined once a newer one comes", () =>
  Effect.gen(function* () {
    const chat = conversation();
    yield* wait(
      chat.sink.record(
        {
          kind: "proposal",
          id: "proposal:s0:old",
          at: 1,
          turn: "t0",
          text: "1. Old",
          state: "open",
          engine: "claude",
        },
        true,
      ),
    );
    const { port } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "plan again" }, place)));
    yield* wait(
      turns.update({ kind: "proposal", turn: "running", id: "new", text: "1. New" }, port),
    );
    expect(chat.of("proposal").map((entry) => [entry.text, entry.state])).toEqual([
      ["1. Old", "refined"],
      ["1. New", "open"],
    ]);
  }));

test("a card the driver joined to its call goes on the call's record whenever it comes, written at once", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "chart it" }, place)));
    yield* wait(turns.update(tool("toolu_1", { title: "mcp__matter__matter_graph_chart" }), port));
    yield* wait(
      turns.update({ kind: "under-call", call: "toolu_1", id: "c1", shows: { card: chart } }, port),
    );
    yield* wait(turns.update(tool("toolu_2", { title: "mcp__matter__matter_graph_chart" }), port));
    prompts[0]?.answer(done);
    yield* acknowledged();
    // After its turn ended, too; and one for a call never reported shows nowhere.
    yield* wait(
      turns.update({ kind: "under-call", call: "toolu_2", id: "c2", shows: { card: chart } }, port),
    );
    yield* wait(
      turns.update({ kind: "under-call", call: "toolu_9", id: "c9", shows: { card: chart } }, port),
    );
    expect(chat.of("tool").map((call) => [call.id, call.status, call.card?.view])).toEqual([
      ["s1:toolu_1", "completed", "chart"],
      ["s1:toolu_2", "completed", "chart"],
    ]);
    expect(chat.written.some((entry) => entry.kind === "tool" && entry.card)).toBe(true);
  }));

test("a card drawn while its call runs shows its answer on that call through the conversation, with no engine to join it", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "propose it" }, place)));
    yield* wait(turns.update(tool("toolu_1", { title: "mcp__matter__matter_graph_chart" }), port));
    const running = { ...chart, phase: "running" as const, data: { input: { days: 7 } } };
    yield* wait(
      turns.update(
        { kind: "under-call", call: "toolu_1", id: "c1", shows: { card: running } },
        port,
      ),
    );
    prompts[0]?.answer(done);
    yield* acknowledged();
    // The engine rested: no driver joins this, the conversation does.
    expect(yield* wait(turns.showAgain({ id: "c1", ...chartTool, shows: { card: chart } }))).toBe(
      true,
    );
    expect(chat.of("tool").map((call) => [call.id, call.card && cardShowing(call.card)])).toEqual([
      ["s1:toolu_1", { kind: "answered", input: { days: 7 }, result: { points: [1, 2] } }],
    ]);
    // Its last showing lets the call go.
    expect(yield* wait(turns.showAgain({ id: "c1", ...chartTool, shows: { card: chart } }))).toBe(
      false,
    );
    expect(yield* wait(turns.showAgain({ id: "c9", ...chartTool, shows: { card: chart } }))).toBe(
      false,
    );
  }));

test("a card with no engine call to sit under is a row of its own in a long session's turn: drawn from its start between the words before and after it, changed in place at its answer, one per call", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port } = connection();
    const turns = turnsOf(chat.sink, "s".repeat(1_000), "opencode");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "chart it" }, place)));
    const turn = turnOf(chat.of("user")[0]) ?? null;
    const of = { ...chartTool, turn };
    yield* wait(turns.update(text("Charting"), port));
    const running = { ...chart, phase: "running" as const, data: { input: { days: 7 } } };
    yield* wait(turns.showAsRow({ id: "c1", ...of, shows: { card: running } }));
    // The same engine message goes on, below the row.
    yield* wait(turns.update(text(" on"), port));
    const rows = () =>
      chat
        .of("card")
        .map((row) => [row.id, row.turn, row.tool, row.card && cardShowing(row.card).kind]);
    expect(rows()).toEqual([["card:c1", turn, "matter_graph_chart", "running"]]);
    for (const row of chat.of("card")) expect(invalidEntry(row)).toBeUndefined();
    expect(chat.of("agent").map((said) => said.text)).toEqual(["Charting", " on"]);
    // Its answer changes the same row, which nothing ties to the engine's call.
    yield* wait(turns.update(tool("call_1", { title: "matter_graph_chart" }), port));
    expect(yield* wait(turns.showAgain({ id: "c1", ...of, shows: { card: chart } }))).toBe(true);
    expect(rows()).toEqual([["card:c1", turn, "matter_graph_chart", "answered"]]);
    expect(chat.of("tool").every((call) => call.card === undefined)).toBe(true);
    // A card taken away that never drew makes no row.
    yield* wait(turns.showAsRow({ id: "c2", ...of, shows: { card: null } }));
    expect(yield* wait(turns.showAgain({ id: "c2", ...of, shows: { card: chart } }))).toBe(false);
    expect(rows()).toHaveLength(1);
  }));

test("a card that arrives once its call's turn has ended is that turn's row, and leaves the running turn's words be", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts } = connection();
    const turns = turnsOf(chat.sink, "s1", "opencode");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "chart it" }, place)));
    const first = turnOf(chat.of("user")[0]) ?? null;
    prompts[0]?.answer(done);
    yield* acknowledged();
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "and then" }, place)));
    yield* wait(turns.update(text("Next"), port));
    // The first turn's call answered; its card comes now, in the second.
    yield* wait(turns.showAsRow({ id: "c1", ...chartTool, turn: first, shows: { card: chart } }));
    yield* wait(turns.update(text(" words"), port));
    expect(chat.of("card").map((row) => row.turn)).toEqual([first]);
    expect(chat.of("agent").map((said) => said.text)).toEqual(["Next words"]);
  }));

test("a window a call opened stays on the call's record, or on its own row, through what the call shows after, and the journal reads both back", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "open it" }, place)));
    yield* wait(turns.update(tool("toolu_1", { title: "mcp__matter__matter_graph_chart" }), port));
    const opened = {
      quark: { id: "graph", title: "Graph" },
      at: { view: "chart", params: { days: 7 } },
    };
    yield* wait(
      turns.update({ kind: "under-call", call: "toolu_1", id: "c1", shows: { opened } }, port),
    );
    yield* wait(
      turns.update({ kind: "under-call", call: "toolu_1", id: "c1", shows: { card: chart } }, port),
    );
    const [call] = chat.of("tool");
    expect([call?.opened, call?.card?.view]).toEqual([opened, "chart"]);
    expect(call && invalidEntry(call)).toBeUndefined();
    const turn = turnOf(chat.of("user")[0]) ?? null;
    const elsewhere = { ...opened, computer: "6f1c3f0e-1d2b-4c3a-9e8f-7a6b5c4d3e2f" };
    yield* wait(turns.showAsRow({ id: "c2", ...chartTool, turn, shows: { opened: elsewhere } }));
    const [row] = chat.of("card");
    expect(row?.opened).toEqual(elsewhere);
    expect(row && invalidEntry(row)).toBeUndefined();
    // A record from before, with no window, still reads.
    const { opened: _, ...before } = row ?? {};
    expect(invalidEntry(before as typeof row & {})).toBeUndefined();
  }));

test("a running card whose call ends with no answer leaves the failure's own words in its place, under its call or in its row", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "chart it" }, place)));
    yield* wait(turns.update(tool("toolu_1", { title: "mcp__matter__matter_graph_chart" }), port));
    const running = { ...chart, phase: "running" as const, data: { input: { days: 7 } } };
    yield* wait(
      turns.update(
        { kind: "under-call", call: "toolu_1", id: "c1", shows: { card: running } },
        port,
      ),
    );
    const declined = { card: null, ended: "The person didn't run the command." };
    expect(yield* wait(turns.showAgain({ id: "c1", ...chartTool, shows: declined }))).toBe(true);
    expect(chat.of("tool").map((call) => [call.card, call.ended])).toEqual([
      [undefined, "The person didn't run the command."],
    ]);
    const turn = turnOf(chat.of("user")[0]) ?? null;
    yield* wait(turns.showAsRow({ id: "c2", ...chartTool, turn, shows: { card: running } }));
    const cancelled = { card: null, ended: "The task was cancelled." };
    expect(yield* wait(turns.showAgain({ id: "c2", ...chartTool, shows: cancelled }))).toBe(true);
    expect(chat.of("card").map((row) => [row.card, row.ended])).toEqual([
      [undefined, "The task was cancelled."],
    ]);
  }));
