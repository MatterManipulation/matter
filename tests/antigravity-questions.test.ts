import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { afterAll, expect } from "vitest";
import { antigravityDriver } from "../src/agent/drivers/antigravity.ts";
import {
  type DriverHost,
  EngineLauncher,
  type QuestionReply,
  type QuestionRequest,
} from "../src/agent/drivers/engine.ts";
import { fakeHost } from "./fake-engine.ts";
import { type Item, recordedAgy, recording, sends, through } from "./recorded-agy.ts";

// The real `agy` asking its questions as forms, replayed: an answer the
// driver writes must be the one written then
// (`tests/fixtures/antigravity/README.md`).

const TEMPS = join(tmpdir(), `agy-questions-temps-${process.pid}`);
afterAll(() => rm(TEMPS, { recursive: true, force: true }));

const folder = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "agy-questions-test-"))),
  (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
);
/** A session of `scene`, its one prompt sent, Stop pressed once `stopOn` says
 * so, and its events to the turn's end. */
const asking = Effect.fnUntraced(function* (
  scene: string | Item[],
  ask: DriverHost["ask"],
  stopOn?: Effect.Effect<void>,
) {
  const root = yield* folder;
  const agy = recordedAgy([scene], { root });
  const driver = yield* antigravityDriver({
    binary: "/agy",
    env: { PATH: "/bin" },
    temps: TEMPS,
    brain: join(TEMPS, "brain"),
    limits: () => Effect.succeed(undefined),
  }).pipe(Effect.provideService(EngineLauncher, agy));
  const session = yield* driver.open(
    { folder: root, mode: "asks", choices: { model: "gemini-3.8-flash", thought_level: "low" } },
    fakeHost({ ask }),
  );
  const seen = yield* session.events.pipe(
    Stream.takeUntil((event) => event.kind === "turn-ended"),
    Stream.runCollect,
    Effect.forkScoped,
  );
  const items = typeof scene === "string" ? recording(scene) : scene;
  const prompt = items.find(sends("session/prompt")) as {
    in: { params: { prompt: { text: string }[] } };
  };
  yield* session.prompt({
    input: [{ kind: "text", text: prompt.in.params.prompt[0]?.text ?? "" }],
    turn: "t1",
    speaker: "person",
  });
  if (stopOn) yield* Effect.andThen(stopOn, session.interrupt);
  const events = [...(yield* Fiber.join(seen))];
  expect(yield* agy.unmade).toEqual([]);
  return events;
});
/** What the person answers each question card, and the cards they saw. */
const person = (reply: QuestionReply) => {
  const cards: QuestionRequest[] = [];
  return {
    cards,
    ask: (card: QuestionRequest) =>
      Effect.sync(() => {
        cards.push(card);
        return reply;
      }),
  };
};

it.effect("agy's questions are one card, answered with picks and the person's own words", () =>
  Effect.gen(function* () {
    const { cards, ask } = person({
      action: "accept",
      content: { q1: "2", q2: { picked: ["2"], own: "a pinch of nutmeg" } },
    });
    const events = yield* asking("ask", ask);
    expect(cards).toEqual([
      {
        kind: "agent",
        id: "1",
        call: "t1/call_6079444761623171436",
        fields: [
          {
            key: "q1",
            title: "Tea or coffee?",
            required: false,
            kind: "choice",
            options: [
              { value: "1", title: "(Recommended) Tea" },
              { value: "2", title: "Coffee" },
            ],
            own: true,
          },
          {
            key: "q2",
            title: "Which toppings?",
            required: false,
            kind: "choices",
            options: [
              { value: "1", title: "(Recommended) Milk" },
              { value: "2", title: "Sugar" },
              { value: "3", title: "Honey" },
            ],
            own: true,
          },
        ],
      },
    ]);
    // Asked of the step the conversation shows, which the turn goes on from.
    expect(events.some((event) => event.kind === "tool" && event.call === cards[0]?.call)).toBe(
      true,
    );
    expect(events.at(-1)).toMatchObject({ kind: "turn-ended", end: { outcome: "completed" } });
  }).pipe(Effect.scoped),
);

it.effect("a declined question is agy's declined form, and its turn goes on", () =>
  Effect.gen(function* () {
    const events = yield* asking("ask-decline", person({ action: "decline" }).ask);
    expect(events.at(-1)).toMatchObject({ kind: "turn-ended", end: { outcome: "completed" } });
  }).pipe(Effect.scoped),
);

it.effect("Stop withdraws the question, and agy hears it cancelled", () =>
  Effect.gen(function* () {
    const shown = yield* Deferred.make<void>();
    const events = yield* asking(
      "ask-stop",
      () => Effect.andThen(Deferred.succeed(shown, undefined), Effect.never),
      Deferred.await(shown),
    );
    expect(events.at(-1)).toMatchObject({ kind: "turn-ended", end: { outcome: "cancelled" } });
  }).pipe(Effect.scoped),
);

/** The `ask` recording through its form, changed by `change`, the form
 * declined; then its turn ended. */
const declined = (change: (line: string) => string): Item[] => [
  ...through(
    recording("ask"),
    (item) => "out" in item && item.out.method === "elicitation/create",
  ).map((item) => ("out" in item ? (JSON.parse(change(JSON.stringify(item))) as Item) : item)),
  { in: { jsonrpc: "2.0", id: "1", result: { action: "decline" } } },
  { out: { jsonrpc: "2.0", id: 6, result: { stopReason: "end_turn" } } },
];
const options = (count: number) =>
  JSON.stringify(Array.from({ length: count }, (_, at) => ({ const: `${at}`, title: `${at}` })));

for (const [what, change] of [
  [
    "of a call that isn't its question tool's",
    (line) => line.replace('"name":"ask_question"', '"name":"run_command"'),
  ],
  [
    "of a call it never reported",
    (line) => line.replace(/"toolCallId":"call_\d+","mode"/, '"toolCallId":"call_1","mode"'),
  ],
  ["of a link to open", (line) => line.replace('"mode":"form"', '"mode":"url"')],
  ["with a field Matter can't draw", (line) => line.replace('"type":"array"', '"type":"object"')],
  [
    "with more options than Matter draws",
    (line) => line.replace(/"oneOf":\[.*?\]/, `"oneOf":${options(51)}`),
  ],
  [
    "whose options can't be told apart",
    (line) => line.replace('{"const":"2","title":"Coffee"}', '{"const":"1","title":"Coffee"}'),
  ],
] as [string, (line: string) => string][])
  it.effect(`a form ${what} is declined whole, unasked (scene)`, () =>
    Effect.gen(function* () {
      const { cards, ask } = person({ action: "accept", content: {} });
      yield* asking(declined(change), ask);
      expect(cards).toEqual([]);
    }).pipe(Effect.scoped),
  );
