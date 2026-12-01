import { expect, it } from "@effect/vitest";
import {
  CodedError,
  Declined,
  DependencyUnavailable,
  defineCommands,
  defineService,
  defineSettings,
  isCodedFailure,
  isMatterFailure,
  NotListed,
  publicInterface,
  Setting,
} from "@matter/sdk";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { matterFailure } from "../src/sdk/coded-error.ts";
import { failureOf } from "../src/sdk/errors.ts";
import { arrivedFailure } from "../src/sdk/failures.ts";
import { codedFailureIn, codedResult, failureContent } from "../src/sdk/mcp-results.ts";
import { decodeInput } from "../src/sdk/service.ts";

class AlreadySent extends CodedError<AlreadySent>()("ALREADY_SENT", {
  fields: { to: Schema.String },
  message: ({ to }) => `This was sent to ${to}.`,
  guidance: "Send something else.",
  agentGuidance: "Don't send it again.",
}) {}

it.effect(
  "a coded failure is its code, says its words from its fields, and is caught by its code",
  () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        Effect.gen(function* () {
          return yield* new AlreadySent({ to: "team" });
        }),
      );
      expect(failure).toMatchObject({
        _tag: "ALREADY_SENT",
        to: "team",
        message: "This was sent to team.",
        guidance: "Send something else.",
        agentGuidance: "Don't send it again.",
      });
      expect([isCodedFailure(failure), isMatterFailure(failure)]).toEqual([true, false]);
      const caught = yield* Effect.fail(failure).pipe(
        Effect.catchTag("ALREADY_SENT", ({ to }) => Effect.succeed(to)),
      );
      expect(caught).toBe("team");
    }),
);

it("a coded failure stays coded through every boundary, with its fields and never its cause", () => {
  const sent = new AlreadySent({ to: "team" });
  expect(isCodedFailure(sent)).toBe(true);
  const answer = (result: { content: unknown[] } | undefined) => {
    // An uncoded failure answers no result here, and fails the test.
    if (!result) throw new Error("not coded");
    return JSON.parse((result.content[0] as { text: string }).text);
  };
  expect(answer(codedResult(sent))).toEqual({
    ok: false,
    code: "ALREADY_SENT",
    message: "This was sent to team.",
    // An agent reads its own next step where the failure has one.
    guidance: "Don't send it again.",
    to: "team",
  });
  class Unreachable extends CodedError<Unreachable>()("UNREACHABLE", {
    fields: { host: Schema.String, cause: Schema.Defect() },
    message: ({ host }) => `${host} didn't answer.`,
  }) {}
  const wrapped = failureContent(
    new Unreachable({ host: "example.com", cause: new Error("ECONNRESET") }),
  );
  expect(JSON.parse((wrapped.content[0] as { text: string }).text)).toEqual({
    ok: false,
    code: "UNREACHABLE",
    message: "example.com didn't answer.",
    host: "example.com",
  });
  expect(codedFailureIn(failureContent(new Declined()))).toMatchObject({ code: "DECLINED" });
  class Late extends CodedError<Late>()("LATE", {
    fields: { by: Schema.Int, reason: Schema.optionalKey(Schema.String) },
    message: "It's late.",
  }) {}
  // An optional field left out crosses a process boundary as left out.
  expect(failureOf(new Late({ by: 3 }))).toEqual({
    message: "It's late.",
    code: "LATE",
    detail: { by: 3 },
  });
});

it("a failure's guidance comes from its fields as its message does, here and once it has crossed", () => {
  class NotRunning extends CodedError<NotRunning>()("NOT_RUNNING", {
    fields: { title: Schema.String, why: Schema.Literals(["starting", "off", "ended"]) },
    message: ({ title }) => `${title} isn't running.`,
    guidance: ({ why }) =>
      why === "starting"
        ? "Call again in a few seconds."
        : why === "off"
          ? "Turn it on in Settings."
          : undefined,
  }) {}
  const failure = (why: "starting" | "off" | "ended") => new NotRunning({ title: "Notes", why });
  expect([
    failure("starting").guidance,
    failure("off").guidance,
    failure("ended").guidance,
  ]).toEqual(["Call again in a few seconds.", "Turn it on in Settings.", undefined]);
  // To an agent, and to another process: the case's own, or none at all.
  const text = (failureContent(failure("off")).content[0] as { text: string }).text;
  expect(JSON.parse(text)).toMatchObject({ guidance: "Turn it on in Settings." });
  expect(failureOf(failure("ended"))).toEqual({
    message: "Notes isn't running.",
    code: "NOT_RUNNING",
    detail: { title: "Notes", why: "ended" },
  });
  // Read back as its class from its fields, where it arrives, it says the same.
  const arrived = arrivedFailure(Schema.Union([NotRunning]), failureOf(failure("starting")));
  expect([arrived instanceof NotRunning, arrived.guidance]).toEqual([
    true,
    "Call again in a few seconds.",
  ]);
});

it("a failure's agent guidance comes from its fields as its guidance does, here and once it has crossed", () => {
  class Unread extends CodedError<Unread>()("UNREAD", {
    fields: { path: Schema.String, kind: Schema.Literals(["file", "folder"]) },
    message: ({ path }) => `${path} couldn't be read.`,
    guidance: "Check that it is still there.",
    agentGuidance: ({ path, kind }) =>
      kind === "file" ? `Read ${path} again with matter_files_read.` : undefined,
  }) {}
  const file = new Unread({ path: "notes.md", kind: "file" });
  const folder = new Unread({ path: "notes", kind: "folder" });
  expect([file.agentGuidance, folder.agentGuidance]).toEqual([
    "Read notes.md again with matter_files_read.",
    undefined,
  ]);
  // An agent reads its own where there is one, else the person's.
  const said = (failure: Unread) =>
    JSON.parse((failureContent(failure).content[0] as { text: string }).text).guidance;
  expect([said(file), said(folder)]).toEqual([
    "Read notes.md again with matter_files_read.",
    "Check that it is still there.",
  ]);
  expect(failureOf(file)).toMatchObject({
    agentGuidance: "Read notes.md again with matter_files_read.",
  });
  expect(failureOf(folder)).not.toHaveProperty("agentGuidance");
  const arrived = arrivedFailure(Schema.Union([Unread]), failureOf(file));
  expect(arrived.agentGuidance).toBe("Read notes.md again with matter_files_read.");
});

it("a setting or command a quark uses but doesn't list fails coded, naming the field and key", () => {
  expect(failureOf(new NotListed({ field: "settings", key: "compact" }))).toMatchObject({
    code: "NOT_LISTED",
    detail: { field: "settings", key: "compact" },
  });
});

it("Matter's own failures say so, and carry their words", () => {
  const missing = new DependencyUnavailable({ provider: "counter", state: "connecting" });
  expect([isMatterFailure(missing), isMatterFailure(new Declined())]).toEqual([true, true]);
  expect(missing.message).toBe("counter is starting.");
  expect(isCodedFailure(new Error("plain"))).toBe(false);
  // A test builds one as Matter sends it: never sent, or perhaps run.
  const sent = new DependencyUnavailable({
    provider: "counter",
    state: "unavailable",
    mayHaveRun: true,
  });
  expect(sent.mayHaveRun).toBe(true);
  expect(failureOf(sent).detail).toMatchObject({ mayHaveRun: true });
});

it("a failure's fields can't take its words' keys, and its code is UPPER_SNAKE_CASE", () => {
  expect(() =>
    CodedError<never>()("BAD", { fields: { message: Schema.String } as never, message: "x" }),
  ).toThrow(/message/);
  expect(() => CodedError<never>()("bad-code", { message: "x" })).toThrow(/UPPER_SNAKE_CASE/);
});

const Notes = defineService("notes", {
  state: Schema.Struct({ notes: Schema.Array(Schema.String) }),
  add: { input: { text: Schema.NonEmptyString }, output: Schema.Int, errors: [AlreadySent] },
  clear: {},
});

it("each member is a ref by its name: a bare schema is state, anything else a method", () => {
  expect([Notes.state.kind, Notes.add.kind, Notes.clear.kind]).toEqual([
    "state",
    "method",
    "method",
  ]);
  expect([Notes.add.service, Notes.add.member]).toEqual(["notes", "add"]);
});

it.effect("a method's input decodes strictly: an unknown or missing key fails", () =>
  Effect.gen(function* () {
    expect(yield* decodeInput(Notes.add)({ text: "milk" })).toEqual({ text: "milk" });
    const extra = yield* Effect.exit(decodeInput(Notes.add)({ text: "milk", more: 1 }));
    const missing = yield* Effect.exit(decodeInput(Notes.add)({}));
    expect([Exit.isFailure(extra), Exit.isFailure(missing)]).toEqual([true, true]);
  }),
);

it.effect("a method without input takes nothing, or an empty object, and nothing else", () =>
  Effect.gen(function* () {
    expect(yield* decodeInput(Notes.clear)(undefined)).toBeUndefined();
    expect(yield* decodeInput(Notes.clear)({})).toBeUndefined();
    const refused = yield* Effect.forEach([{ extra: 1 }, 5, "x", null, []], (input) =>
      Effect.map(Effect.exit(decodeInput(Notes.clear)(input)), Exit.isFailure),
    );
    expect(refused).toEqual([true, true, true, true, true]);
    const empty = defineService("empty", { run: { input: {} } });
    expect(yield* decodeInput(empty.run)({})).toEqual({});
    expect(Exit.isFailure(yield* Effect.exit(decodeInput(empty.run)(42)))).toBe(true);
  }),
);

it("a service's member takes any camelCase name but those every object has", () => {
  // Verbs an author reaches for, each a name a contract's key has or once reserved.
  const verbs = ["use", "call", "name", "key", "apply", "bind", "length", "context", "of", "pipe"];
  const Verbs = defineService("verbs", Object.fromEntries(verbs.map((verb) => [verb, {}])));
  for (const verb of verbs)
    expect(Verbs[verb]).toMatchObject({ kind: "method", service: "verbs", member: verb });
  for (const taken of ["constructor", "toString", "hasOwnProperty"])
    expect(() => defineService("notes", { [taken]: {} })).toThrow(
      `notes.${taken}: every object has a ${taken} already`,
    );
  expect(() => defineService("notes", { add_one: {} })).toThrow(/camelCase/);
  expect(() => defineService("Notes", { add: {} })).toThrow(/lowercase/);
  expect(() => defineService("notes", {})).toThrow(/no members/);
});

it("a state with an input is no call, and no contract has one yet", () => {
  const log = {
    input: { id: Schema.String },
    state: Schema.Struct({ lines: Schema.Array(Schema.String) }),
  };
  expect(defineService("devices", { log }).log).toMatchObject({ kind: "follow", member: "log" });
  for (const called of ["output", "permission", "timeout", "tool"])
    expect(() => defineService("devices", { log: { ...log, [called]: {} } } as never)).toThrow(
      `devices.log: a state with an input is no call, so it has no ${called}`,
    );
  expect(() =>
    publicInterface({ provider: "p", name: "devices" }, { v1: { log } } as never),
  ).toThrow("devices.log: a state with an input can't be in a public interface yet");
});

it("a contract's member takes no name its key or its client has", () => {
  const counter = (member: string) =>
    publicInterface({ provider: "p", name: "counter" }, { v1: { [member]: {} } } as never);
  for (const taken of ["use", "key", "of", "pipe", "name", "length", "toString"])
    expect(() => counter(taken)).toThrow(`counter.${taken}: a contract's key has a ${taken}`);
  expect(() => counter("availability")).toThrow("a contract's client has an availability");
  // What the key doesn't have is free on a contract too.
  expect(() => counter("call")).not.toThrow();
});

const CounterA = publicInterface(
  { provider: "provider-a", name: "counter" },
  { v1: { read: { output: Schema.Int } }, v2: { read: { output: Schema.Int }, reset: {} } },
);
const CounterB = publicInterface(
  { provider: "provider-b", name: "counter" },
  { v1: { read: { output: Schema.Int } } },
);

it.effect("a contract version is a key its consumer yields for its client, one per provider", () =>
  Effect.gen(function* () {
    expect([CounterA.v1.key, CounterB.v1.key, CounterA.v2.key]).toEqual([
      "@matter/provider-a/counter@v1",
      "@matter/provider-b/counter@v1",
      "@matter/provider-a/counter@v2",
    ]);
    expect([CounterA.v2.reset.kind, CounterA.v2.read.member]).toEqual(["method", "read"]);
    const read = Effect.gen(function* () {
      return yield* (yield* CounterB.v1).read();
    });
    expect(
      yield* Effect.provideService(read, CounterB.v1, {
        read: () => Effect.succeed(2),
        availability: Stream.empty,
      }),
    ).toBe(2);
    // The other provider's same-named version supplies nothing for this one.
    const wrong = Effect.provideService(read, CounterA.v1 as never, {
      read: () => Effect.succeed(1),
    });
    expect(Exit.isFailure(yield* Effect.exit(wrong as Effect.Effect<number>))).toBe(true);
  }),
);

it("a contract names a quark as its provider, and versions are v1, v2 and on", () => {
  expect(() =>
    publicInterface({ provider: "Not A Quark", name: "counter" }, { v1: { read: {} } }),
  ).toThrow(/no quark id/);
  expect(() => publicInterface({ provider: "p", name: "counter" }, { v0: { read: {} } })).toThrow(
    /v1, v2/,
  );
  expect(() => publicInterface({ provider: "p", name: "counter" }, {})).toThrow(/no version/);
});

it("settings keep their rows and defaults; a default that isn't a value is refused", () => {
  const settings = defineSettings({
    compact: Setting.toggle({ title: "Compact rows", help: "Fits more rows.", default: false }),
    sort: Setting.select({
      title: "Sort",
      help: "Order of rows.",
      options: [
        { value: "new", label: "Newest" },
        { value: "old", label: "Oldest" },
      ],
      default: "new",
    }),
    token: Setting.secret({ title: "Token", help: "From the site's settings.", key: "token" }),
  });
  expect([settings.compact.kind, settings.sort.spec.default, settings.token.kind]).toEqual([
    "setting",
    "new",
    "secret",
  ]);
  expect(() =>
    defineSettings({
      size: Setting.number({ title: "Size", help: "x", min: 1, max: 5, default: 9 }),
    }),
  ).toThrow(/default/);
});

it("a number's and a text's rows keep what their control draws, and impossible rows are refused", () => {
  const size = Setting.number({ title: "Size", help: "x", min: 1, max: 5, step: 1, default: 3 });
  expect([size.row.min, size.row.max, size.row.step]).toEqual([1, 5, 1]);
  expect(() => Setting.number({ title: "Size", help: "x", min: 5, max: 1, default: 3 })).toThrow(
    /min \(5\) is above its max \(1\)/,
  );
  expect(() =>
    Setting.select({
      title: "Sort",
      help: "x",
      options: [
        { value: "new", label: "Newest" },
        { value: "new", label: "Latest" },
      ],
      default: "new",
    }),
  ).toThrow(/"new" twice/);
});

it("a text setting counts its length in code points, as a person counts characters", () => {
  const name = Setting.text({ title: "Name", help: "x", maxLength: 3, default: "" });
  expect(name.row.maxLength).toBe(3);
  // Three emoji are six UTF-16 units and three characters.
  expect([Schema.is(name.schema)("🌍🌍🌍"), Schema.is(name.schema)("🌍🌍🌍🌍")]).toEqual([
    true,
    false,
  ]);
});

it("a command with neither run nor open is the window's own; both at once is refused", () => {
  const commands = defineCommands({
    clear: { title: "Clear", keys: ["Mod+K"], run: Notes.clear },
    search: { title: "Search", keys: ["Mod+F"] },
  });
  expect([commands.clear.window, commands.search.window]).toEqual([false, true]);
  expect(() =>
    defineCommands({
      both: { title: "Both", keys: [], run: Notes.clear, open: { view: "main" } } as never,
    }),
  ).toThrow(/both/);
});

it.effect("a method fills its default and refuses a refinement before acting", () =>
  Effect.gen(function* () {
    const Counter = defineService("counter", {
      read: {
        input: {
          n: Schema.Int.check(Schema.makeFilter((n) => n % 2 === 1)).pipe(
            Schema.withDecodingDefaultKey(Effect.succeed(7)),
          ),
        },
      },
    });
    expect(yield* decodeInput(Counter.read)({})).toEqual({ n: 7 });
    for (const input of [{ n: 8 }, { n: 7, extra: true }]) {
      expect(Exit.isFailure(yield* Effect.exit(decodeInput(Counter.read)(input)))).toBe(true);
    }
  }),
);

it("a contract version's refs name its versioned service, as Matter routes it", () => {
  const Counter = publicInterface(
    { provider: "board", name: "counter" },
    { v1: { read: { output: Schema.Int } }, v2: { read: { output: Schema.Int } } },
  );
  expect([Counter.v1.read.service, Counter.v2.read.service]).toEqual(["counter@1", "counter@2"]);
});

it("one of Matter's failures keeps the prose its words are made of out of its detail", () => {
  class Unsaved extends matterFailure<Unsaved>()("UNSAVED", {
    fields: { file: Schema.String, reason: Schema.String },
    unsent: ["reason"],
    message: ({ file, reason }) => `${file} couldn't be saved: ${reason}`,
  }) {}
  const unsaved = new Unsaved({ file: "notes.json", reason: "the disk is full" });
  expect(unsaved.message).toBe("notes.json couldn't be saved: the disk is full");
  expect(unsaved.detail).toEqual({ file: "notes.json" });
  expect(failureOf(unsaved)).toEqual({
    code: "UNSAVED",
    message: "notes.json couldn't be saved: the disk is full",
    detail: { file: "notes.json" },
  });
  // With nothing else to send it has no detail at all.
  class Refused extends matterFailure<Refused>()("REFUSED", {
    fields: { reason: Schema.String },
    unsent: ["reason"],
    message: ({ reason }) => `It was refused: ${reason}`,
  }) {}
  expect(new Refused({ reason: "no" }).detail).toBeUndefined();
});

it("a failure is made the same with an optional field left out or given as undefined", () => {
  class Moved extends CodedError<Moved>()("MOVED", {
    fields: { to: Schema.optionalKey(Schema.String), cause: Schema.Defect() },
    message: ({ to }) => (to ? `It moved to ${to}.` : "It moved."),
  }) {}
  // TypeScript takes both; Effect's own class refuses the second.
  const given = new Moved({ to: undefined as unknown as string, cause: undefined });
  expect(given.message).toBe("It moved.");
  expect(given.detail).toBeUndefined();
  expect("to" in given).toBe(false);
  expect(new Moved({ to: "the attic", cause: new Error("why") }).message).toBe(
    "It moved to the attic.",
  );
});
