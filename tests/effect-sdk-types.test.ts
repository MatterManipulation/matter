import type { Mutable, ReadonlyValue } from "../src/sdk/readonly-value.ts";
import { defineViews } from "../src/sdk/views.ts";
// What the Effect SDK refuses to compile. Each refusal is a
// `@ts-expect-error` beside the version that compiles: Matter's type check
// fails if a refusal starts compiling, or the version beside it stops. The
// functions never run; vitest runs the `expectTypeOf` checks, which the type
// check reads too.

import {
  CodedError,
  type DependencyUnavailable,
  defineCommands,
  defineService,
  defineSettings,
  type MatterFailure,
  type PersonMessage,
  publicInterface,
  Setting,
  type StateMigrationFailed,
  type StateUnreadable,
  type StateWriteFailed,
} from "@matter/sdk";
import {
  Call,
  Copies,
  defineQuark,
  Forks,
  Gluons,
  type Handlers,
  implement,
  Person,
  Poller,
  Quark,
  type QuarkAgent,
  State,
  Windows,
} from "@matter/sdk/backend";
import {
  type CallHandle,
  useCall,
  useCommand,
  // Named apart from the old useRead(load, deps), whose lint options biome.json still holds.
  useRead as useKeyedRead,
  useLive,
  useSetting,
} from "@matter/sdk/window";
import { runQuark, startQuark } from "@matter/testing";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { expectTypeOf, test } from "vitest";

class Full extends CodedError<Full>()("FULL", {
  fields: { limit: Schema.Int },
  message: "Full.",
}) {}
class Other extends CodedError<Other>()("OTHER", { message: "Other." }) {}

const Notes = defineService("notes", {
  state: Schema.Struct({ notes: Schema.Array(Schema.String) }),
  draft: Schema.Struct({ text: Schema.String }),
  // The same shape as state: only the member each state was made for tells them apart.
  archive: Schema.Struct({ notes: Schema.Array(Schema.String) }),
  add: { input: { text: Schema.String }, output: Schema.Int, errors: [Full] },
  clear: {},
});
const Tally = defineService("tally", { total: { output: Schema.Int } });
const Scalars = defineService("scalars", {
  count: Schema.Int,
  picked: Schema.NullOr(Schema.Struct({ id: Schema.String })),
});

// Two providers' contracts with one local name, version and shape, which only
// `provider` tells apart.
const CounterA = publicInterface(
  { provider: "provider-a", name: "counter" },
  { v1: { read: { output: Schema.Int } } },
);
const CounterB = publicInterface(
  { provider: "provider-b", name: "counter" },
  { v1: { read: { output: Schema.Int } } },
);

class Site extends Context.Service<Site, { readonly status: Effect.Effect<string> }>()(
  "test/Site",
) {}
class Clock2 extends Context.Service<Clock2, { readonly now: Effect.Effect<number> }>()(
  "test/Clock2",
) {}
const siteLayer = Layer.succeed(Site, { status: Effect.succeed("up") });

const totalOf = (read: Effect.Effect<number, unknown>) => [
  implement(Tally, { total: () => Effect.orDie(read) }),
];

function contracts() {
  defineQuark({
    services: [Tally],
    uses: [CounterB.v1],
    start: Effect.gen(function* () {
      const counter = yield* CounterB.v1;
      return [implement(Tally, { total: () => counter.read() })];
    }),
  });
  defineQuark({
    services: [Tally],
    uses: [CounterA.v1],
    // @ts-expect-error NotInUses<"provider-b/counter@v1">: provider-a's same-named version stands in for nothing
    start: Effect.gen(function* () {
      const counter = yield* CounterB.v1;
      return [implement(Tally, { total: () => counter.read() })];
    }),
  });
  defineQuark({
    services: [Tally],
    provide: Layer.succeed(CounterB.v1, {
      read: () => Effect.succeed(1),
      availability: Stream.empty,
    }),
    // @ts-expect-error NotInUses<"provider-b/counter@v1">: a layer can't stand in for uses
    start: Effect.gen(function* () {
      const counter = yield* CounterB.v1;
      return [implement(Tally, { total: () => counter.read() })];
    }),
  });
  defineQuark({
    services: [Tally],
    // @ts-expect-error NotInUses<"provider-b/counter@v1">, used in a handler
    start: Effect.succeed([
      implement(Tally, { total: () => CounterB.v1.use((counter) => counter.read()) }),
    ]),
  });
  // An item is held only of a provider whose version it uses.
  const held = Gluons.ref(CounterB.v1, "counter", "c1").pipe(Effect.as(1), Effect.orDie);
  defineQuark({
    services: [Tally],
    uses: [CounterB.v1],
    start: Effect.succeed([implement(Tally, { total: () => held })]),
  });
  defineQuark({
    services: [Tally],
    uses: [CounterA.v1],
    // @ts-expect-error NotInUses<"provider-b/counter@v1">: provider-a's items are all it may hold
    start: Effect.succeed([implement(Tally, { total: () => held })]),
  });
}

const places = defineViews({ main: { title: "Main", params: Schema.Struct({}) } });

function viewRefs() {
  const views = defineViews({
    list: { title: "List", params: Schema.Struct({}) },
    entry: { title: "Entry", params: Schema.Struct({ id: Schema.String }) },
    sent: { title: "Sent", card: { input: Schema.String, result: Schema.String } },
  });
  const opens = [
    Windows.open(views.entry, { id: "one" }),
    // @ts-expect-error a name string is no place ref
    Windows.open("entry", { id: "one" }),
    // @ts-expect-error the ref types its params
    Windows.open(views.entry, { id: 1 }),
    // @ts-expect-error required params stay required
    Windows.open(views.entry, {}),
    // @ts-expect-error cards are no places
    Windows.open(views.sent, {}),
  ];
  void opens;
  defineService("cards", {
    send: { tool: { title: "Send", description: "Sends.", card: views.sent } },
  });
  defineService("cards", {
    // @ts-expect-error a place is no card
    send: { tool: { title: "Send", description: "Sends.", card: views.entry } },
  });
  defineService("tools", {
    // @ts-expect-error a read asks nothing
    ask: { tool: { title: "Ask", description: "Asks.", read: true, asks: true } },
    // @ts-expect-error a read destroys nothing
    wipe: { tool: { title: "Wipe", description: "Wipes.", read: true, destructive: true } },
    write: { tool: { title: "Write", description: "Writes.", asks: true, destructive: true } },
  });
  defineCommands({ list: { title: "List", keys: [], open: { view: views.list } } });
  defineCommands({
    entry: { title: "Entry", keys: [], open: { view: views.entry, params: { id: "one" } } },
  });
  defineCommands({
    // @ts-expect-error a command's params come from its view
    entry: { title: "Entry", keys: [], open: { view: views.entry, params: { id: 1 } } },
  });
  // @ts-expect-error a command must supply its view's required params
  defineCommands({ entry: { title: "Entry", keys: [], open: { view: views.entry } } });
  // @ts-expect-error commands open place refs
  defineCommands({ list: { title: "List", keys: [], open: { view: "list" } } });
}

function calls() {
  defineQuark({
    services: [Tally],
    start: Effect.succeed([
      implement(Tally, {
        total: () =>
          Effect.gen(function* () {
            yield* Person.confirm({ title: "Count?", confirmLabel: "Count" });
            yield* Windows.open(places.main, {});
            return (yield* Call).id.length;
          }),
      }),
    ]),
  });
  defineQuark({
    services: [Tally],
    // @ts-expect-error OnlyInACall<"start">: Windows.open in start
    start: Effect.gen(function* () {
      yield* Windows.open(places.main, {});
      return totalOf(Effect.succeed(1));
    }),
  });
  defineQuark({
    services: [Tally],
    // @ts-expect-error OnlyInACall<"start">: Matter's service reached by hand still needs its call
    start: Effect.as(
      Windows.use((windows) => windows.open(places.main, {})),
      totalOf(Effect.succeed(1)),
    ),
  });
  defineQuark({
    services: [Tally],
    provide: Layer.succeed(Call, {
      id: "fake",
      caller: { kind: "window" },
      agent: undefined,
      ownAgent: undefined,
      attach: () => Effect.void,
    }),
    // @ts-expect-error OnlyInACall<"start">: a layer can't make start a call
    start: Effect.as(Windows.open(places.main, {}), totalOf(Effect.succeed(1))),
  });
  defineQuark({
    services: [Tally],
    // @ts-expect-error OnlyInACall<"start">: a confirmation in start
    start: Effect.as(
      Person.confirm({ title: "Start?", confirmLabel: "Start" }),
      totalOf(Effect.succeed(1)),
    ),
  });
  return Effect.gen(function* () {
    yield* Poller.every(
      "1 minute",
      // @ts-expect-error OnlyInACall<"Poller.every's check">: a confirmation in a poll check
      Person.confirm({ title: "Check?", confirmLabel: "Check" }),
    ).pipe(Effect.asVoid);
    // @ts-expect-error NotCoded<"Poller.every's check">: a check fails with a CodedError
    yield* Poller.every("1 minute", Effect.fail(new Error("down"))).pipe(Effect.asVoid);
    // @ts-expect-error OnlyInACall<"Quark.background's work">: forked work outlives its call
    yield* Quark.background(Windows.open(places.main, {})).pipe(Effect.asVoid);
    yield* Poller.every("1 minute", Effect.succeed(1), {
      tell: () => Person.notify({ title: "Changed" }),
    }).pipe(Effect.asVoid);
    yield* Poller.every("1 minute", Effect.succeed(1), {
      // @ts-expect-error OnlyInACall<"Poller.every's tell">: telling is a notification, never a question
      tell: () => Person.confirm({ title: "Changed?", confirmLabel: "Yes" }),
    }).pipe(Effect.asVoid);
  });
}

function requirements() {
  defineQuark({
    services: [Tally],
    provide: Layer.succeed(Site, { status: Effect.succeed("up") }),
    start: Effect.succeed([
      implement(Tally, { total: () => Site.use((s) => s.status).pipe(Effect.as(1)) }),
    ]),
  });
  defineQuark({
    services: [Tally],
    // @ts-expect-error Unprovided<Site>: a handler needs what nothing provides
    start: Effect.succeed([
      implement(Tally, { total: () => Site.use((s) => s.status).pipe(Effect.as(1)) }),
    ]),
  });
  defineQuark({
    services: [Tally],
    provide: Layer.effect(
      Site,
      Clock2.use(() => Effect.succeed({ status: Effect.succeed("up") })),
    ),
    // @ts-expect-error Unprovided<Clock2>: provide's own layer needs what nothing provides
    start: Effect.succeed(totalOf(Effect.succeed(1))),
  });
  defineQuark({
    services: [Tally],
    provide: siteLayer,
    start: Site.use(() => Effect.succeed(totalOf(Effect.succeed(1)))),
  });
  // A handler's own error is the one shown: defineQuark adds none of its own.
  defineQuark({
    services: [Tally],
    start: Effect.succeed([
      implement(Tally, {
        // @ts-expect-error NotInErrors<"OTHER"> alone, with no Unprovided<unknown> beside it
        total: () => Effect.fail(new Other()),
      }),
    ]),
  });
  // A map typed as Handlers says what its handlers need, and is checked as any other.
  const needsSite: Handlers<typeof Tally, Site> = {
    total: () => Site.use((s) => s.status).pipe(Effect.as(1)),
  };
  defineQuark({
    services: [Tally],
    provide: siteLayer,
    start: Effect.succeed([implement(Tally, needsSite)]),
  });
  defineQuark({
    services: [Tally],
    // @ts-expect-error Unprovided<Site>: a typed map keeps what its handlers need
    start: Effect.succeed([implement(Tally, needsSite)]),
  });
  const needsNothing: Handlers<typeof Tally> = {
    // This negative type probe deliberately requires a service its handler type excludes.
    // @ts-expect-error a handler that needs Site, in a map that says it needs nothing
    // @effect-diagnostics-next-line missingEffectContext:off
    total: () => Site.use((s) => s.status).pipe(Effect.as(1)),
  };
  void needsNothing;
  // A requirement widened to unknown is refused, never read as provided.
  const widened = { total: (): Effect.Effect<number, never, unknown> => Effect.succeed(1) };
  defineQuark({
    services: [Tally],
    // @ts-expect-error Unprovided<unknown>: nothing says what the handler needs
    start: Effect.succeed([implement(Tally, widened)]),
  });
  // @ts-expect-error NotImplemented<"notes">: a listed service start doesn't implement
  defineQuark({ services: [Tally, Notes], start: Effect.succeed(totalOf(Effect.succeed(1))) });
  // @ts-expect-error NotInServices<"tally">: an implemented service services doesn't list
  defineQuark({ services: [], start: Effect.succeed(totalOf(Effect.succeed(1))) });
}

function handlers() {
  return Effect.gen(function* () {
    const state = yield* State.memory(Notes.state, { notes: [] });
    const draft = yield* State.memory(Notes.draft, { text: "" });
    const archive = yield* State.memory(Notes.archive, { notes: [] });
    const handlers = {
      state,
      draft,
      archive,
      add: ({ text }: { readonly text: string }) =>
        text ? Effect.succeed(text.length) : Effect.fail(new Full({ limit: 1 })),
      clear: () => state.set({ notes: [] }),
    };
    implement(Notes, handlers);
    implement(Notes, {
      ...handlers,
      // @ts-expect-error NotInErrors<"OTHER">: a failure the method doesn't declare
      add: () => Effect.fail(new Other()),
    });
    implement(Notes, {
      ...handlers,
      // @ts-expect-error NotInErrors<"a plain error: fail with a CodedError">
      add: () => Effect.fail(new Error("full")),
    });
    // @ts-expect-error an answer of another shape
    implement(Notes, { ...handlers, add: () => Effect.succeed("one") });
    // A hook of Matter's fails with any coded failure of the quark's own, none listed.
    implement(Forks, { fork: () => Effect.fail(new Full({ limit: 3 })) });
    implement(Forks, {
      // @ts-expect-error NotInErrors<"a plain error: fail with a CodedError">
      fork: () => Effect.fail(new Error("closing")),
    });
    // `Copies` too: its two members are both the quark's to answer.
    implement(Copies, {
      plan: () => Effect.fail(new Full({ limit: 3 })),
      open: () => Effect.succeed({ instructions: "Commit before you end." }),
    });
    // @ts-expect-error `open` left out
    implement(Copies, { plan: () => Effect.fail(new Full({ limit: 3 })) });
    // So does a gluon kind's: an upstream that didn't answer is the quark's own failure.
    implement(Gluons.of("pinned-note"), {
      find: () => Effect.fail(new Full({ limit: 3 })),
      describe: () => Effect.fail(new Full({ limit: 3 })),
    });
    implement(Gluons.of("pinned-note"), {
      find: () => Effect.succeed({ items: [], more: false }),
      // @ts-expect-error NotInErrors<"a plain error: fail with a CodedError">
      describe: () => Effect.fail(new Error("closing")),
    });
    // @ts-expect-error a Promise, where a handler answers an Effect
    implement(Notes, { ...handlers, clear: async () => undefined });
    // @ts-expect-error one member's state implementing another of the same shape
    implement(Notes, { ...handlers, archive: state });
    // @ts-expect-error a member left out
    implement(Notes, { state, draft, archive, add: handlers.add });
    // @ts-expect-error a member not declared
    implement(Notes, { ...handlers, more: () => Effect.void });
    // A state of any JSON value: one with nothing inside is set, never changed.
    const count = yield* State.memory(Scalars.count, 0);
    yield* count.set(1);
    // @ts-expect-error a number has no draft: set it
    count.change(() => {});
    const picked = yield* State.memory(Scalars.picked, null);
    yield* picked.set(null);
    // The draft is the object it is now, never the null it may be.
    yield* picked.change((draft) => {
      draft.id = "a";
    });
  });
}

function definitionFields() {
  const Cleaner = defineService("cleaner", { clear: {} });
  const settings = defineSettings({
    compact: Setting.toggle({ title: "Compact", help: "x", default: false }),
  });
  const commands = defineCommands({
    clear: { title: "Clear", keys: ["Mod+K"], run: Cleaner.clear },
  });
  const cleaner = implement(Cleaner, { clear: () => Effect.void });
  defineQuark({ services: [Cleaner], settings, commands, start: Effect.succeed([cleaner]) });
  defineQuark({
    services: [Tally],
    settings,
    // @ts-expect-error NotInServices<"cleaner">: a command runs a method of a service the quark doesn't list
    commands,
    start: Effect.succeed(totalOf(Effect.succeed(1))),
  });
}

function declarations() {
  // @ts-expect-error a failure's field named like its words
  CodedError<never>()("BAD", { fields: { message: Schema.String }, message: "x" });
  // A service's member takes a verb a contract's can't: only a contract's version is a key.
  defineService("verbs", { use: {}, call: {}, name: {}, key: {}, apply: {}, of: {}, pipe: {} });
  publicInterface(
    { provider: "p", name: "bad" },
    // @ts-expect-error a contract's member named like its key's own method
    { v1: { use: {} } },
  );
  publicInterface(
    { provider: "p", name: "bad" },
    // @ts-expect-error a contract's member named like its client's own
    { v1: { availability: Schema.Boolean } },
  );
  Setting.select({
    title: "Sort",
    help: "x",
    options: [{ value: "new", label: "Newest" }],
    // @ts-expect-error a default that isn't one of the options
    default: "old",
  });
}

const Board = defineService("board", {
  move: {
    input: { card: Schema.String, to: Schema.String },
    tool: { title: "Move a card", description: "Moves a card.", describes: true },
  },
  read: { output: Schema.Int, tool: { title: "Read the board", description: "Reads." } },
});

function describers() {
  const named = (card: string) => Effect.succeed(card === "c1" ? "Launch" : undefined);
  const handlers = { move: () => Effect.void, read: () => Effect.succeed(1) };
  defineQuark({
    services: [Board],
    start: Effect.gen(function* () {
      return [
        implement(Board, handlers, {
          describe: {
            move: ({ card, to }) =>
              Effect.map(named(card), (name) => name && `Move ${name} to ${to}`),
          },
        }),
      ];
    }),
  });
  // @ts-expect-error a service with a tool that describes its calls takes its describer
  implement(Board, handlers);
  // @ts-expect-error read describes no call
  implement(Board, handlers, {
    describe: { move: () => Effect.succeed("Move"), read: () => Effect.succeed("Read") },
  });
  // @ts-expect-error a describer answers a line of text
  implement(Board, handlers, {
    describe: { move: () => Effect.succeed(1) },
  });
  // @ts-expect-error OnlyInACall<"move">: no call has begun
  implement(Board, handlers, {
    describe: { move: () => Call.use((call) => Effect.succeed(call.id)) },
  });
  // @ts-expect-error a service with no such tool takes no describer
  implement(Tally, { total: () => Effect.succeed(1) }, { describe: {} });
}

test("a branded id stays itself in state a window reads and a draft a handler changes", () => {
  const NoteId = Schema.String.pipe(Schema.brand("NoteId"));
  type NoteId = typeof NoteId.Type;
  type Pinned = { readonly ids: readonly NoteId[]; readonly first: NoteId | null };
  // What useLive and a state's get answer, and what a change's draft is.
  expectTypeOf<ReadonlyValue<Pinned>>().toEqualTypeOf<Pinned>();
  expectTypeOf<Mutable<Pinned>>().toEqualTypeOf<{ ids: NoteId[]; first: NoteId | null }>();
});

test("a stored state's acquisition names each way it fails", () => {
  const stored = State.stored(Notes.state, { file: "notes.json", initial: { notes: [] } });
  expectTypeOf<Effect.Error<typeof stored>>().toEqualTypeOf<
    StateUnreadable | StateMigrationFailed | StateWriteFailed
  >();
});

test("a stored state above version 1 takes a migrate that answers its value", () => {
  const initial = { notes: [] };
  const none = () => ({ notes: [] });
  const shift: number = 3;
  const opened = Effect.gen(function* () {
    yield* State.stored(Notes.state, {
      file: "notes.json",
      initial,
      version: 2,
      migrate: (data, from) => {
        expectTypeOf(data).toEqualTypeOf<unknown>();
        expectTypeOf(from).toEqualTypeOf<number>();
        return { notes: [] };
      },
    });
    // At version 1, named or not, there is nothing to migrate.
    yield* State.stored(Notes.state, { file: "notes.json", initial });
    yield* State.stored(Notes.state, { file: "notes.json", initial, version: 1 });
    // A version only known as it runs needs a migrate.
    yield* State.stored(Notes.state, {
      file: "notes.json",
      initial,
      version: shift,
      migrate: none,
    });
    // @ts-expect-error a version above 1 needs a migrate
    yield* State.stored(Notes.state, { file: "notes.json", initial, version: 2 });
    // @ts-expect-error so does a version only known as it runs
    yield* State.stored(Notes.state, { file: "notes.json", initial, version: shift });
    // @ts-expect-error a migrate at version 1 never runs
    yield* State.stored(Notes.state, { file: "notes.json", initial, version: 1, migrate: none });
    // @ts-expect-error nor does one with no version
    yield* State.stored(Notes.state, { file: "notes.json", initial, migrate: none });
    // @ts-expect-error a stored file can't be named as a copy is
    yield* State.stored(Notes.state, { file: "notes.json.v1.bak", initial });
    // @ts-expect-error nor as a second copy is
    yield* State.stored(Notes.state, { file: "notes.json.v1.2.bak", initial });
    yield* State.stored(Notes.state, {
      file: "notes.json",
      initial,
      version: 2,
      // @ts-expect-error migrate answers the state's value
      migrate: () => ({ notes: [1] }),
    });
  });
  expectTypeOf(opened).toBeObject();
});

test("a person's message kept in state is sent as state answers it", () => {
  // A first message held until its agent exists: State.get answers it readonly.
  const sendHeld = (agent: QuarkAgent, held: ReadonlyValue<PersonMessage>) => agent.send(held);
  expectTypeOf(sendHeld).returns.toEqualTypeOf<Effect.Effect<void, MatterFailure>>();
});

test("a listed setting keeps its row's bounds, for the window that draws it", () => {
  const settings = defineSettings({
    size: Setting.number({ title: "Size", help: "x", min: 1, max: 5, step: 1, default: 3 }),
    name: Setting.text({ title: "Name", help: "x", maxLength: 40, default: "" }),
  });
  expectTypeOf(settings.size.spec.row.min).toEqualTypeOf<number>();
  expectTypeOf(settings.name.spec.row.maxLength).toEqualTypeOf<number | undefined>();
});

test("a used version's client fails with its errors, DEPENDENCY_UNAVAILABLE and Matter's", () => {
  const Store = publicInterface(
    { provider: "store", name: "store" },
    {
      v1: {
        add: { input: { by: Schema.Int }, output: Schema.Int, errors: [Full] },
        size: Schema.Int,
      },
    },
  );
  type Client = (typeof Store.v1)["Service"];
  expectTypeOf<Client["add"]>().parameters.toEqualTypeOf<[input: { readonly by: number }]>();
  expectTypeOf<Effect.Error<ReturnType<Client["add"]>>>().toEqualTypeOf<
    Full | DependencyUnavailable | MatterFailure
  >();
  expectTypeOf<Effect.Success<ReturnType<Client["add"]>>>().toEqualTypeOf<number>();
});

test("the window's handles type what each method takes, answers and fails with", () => {
  type Add = CallHandle<{ readonly text: string }, number, Full>;
  expectTypeOf<Parameters<Add["run"]>>().toEqualTypeOf<[input: { readonly text: string }]>();
  expectTypeOf<Add["problem"]>().toEqualTypeOf<Full | MatterFailure | undefined>();
  type Clear = CallHandle<void, void, never>;
  expectTypeOf<Parameters<Clear["run"]>>().toEqualTypeOf<[]>();
});

function WindowRefusals() {
  const settings = defineSettings({
    compact: Setting.toggle({ title: "Compact", help: "x", default: false }),
    token: Setting.secret({ title: "Token", help: "x", key: "token" }),
  });
  const commands = defineCommands({
    clear: { title: "Clear", keys: ["Mod+K"], run: Notes.clear },
    focus: { title: "Search", keys: ["Mod+F"] },
  });
  const notes = useLive(Notes.state);
  // @ts-expect-error a live value is read-only
  notes.notes.push("milk");
  useCall(Notes.add).run({ text: "milk" });
  // @ts-expect-error a method's input is required as declared
  useCall(Notes.add).run();
  useSetting(settings.compact);
  // @ts-expect-error no window reads a secret back
  useSetting(settings.token);
  useCommand(commands.focus, () => {});
  // @ts-expect-error a command that runs a method is Matter's to run
  useCommand(commands.clear, () => {});
}

const Store = defineService("store", {
  add: {
    input: { by: Schema.Int },
    output: Schema.Int,
    errors: [Full],
    tool: { title: "Add", description: "Adds `by`; answers the total." },
  },
});

function testing() {
  return Effect.gen(function* () {
    const quark = yield* runQuark();
    expectTypeOf(yield* quark.call(Notes.add, { text: "milk" })).toEqualTypeOf<number>();
    expectTypeOf(yield* Effect.flip(quark.agent.call(Store.add, { by: 1 }))).toEqualTypeOf<
      Full | MatterFailure
    >();
    // @ts-expect-error a method without a tool is no agent's to call
    yield* quark.agent.call(Notes.add, { text: "milk" });
    expectTypeOf(yield* quark.read(Notes.state)).toEqualTypeOf<{
      readonly notes: readonly string[];
    }>();
    // @ts-expect-error a method's input is required as declared
    yield* quark.call(Notes.add);
    const consumer = defineQuark({
      services: [Tally],
      uses: [CounterB.v1],
      start: CounterB.v1.useSync((counter) => [implement(Tally, { total: () => counter.read() })]),
    });
    const started = yield* startQuark(consumer);
    yield* started.call(Tally.total);
    // @ts-expect-error a test of this quark calls this quark's own methods
    yield* started.call(Notes.add, { text: "milk" });
    yield* startQuark(consumer, {
      provide: Layer.succeed(CounterB.v1, {
        read: () => Effect.succeed(1),
        availability: Stream.empty,
      }),
    });
  });
}

const Devices = defineService("devices", {
  log: {
    input: { id: Schema.String },
    state: Schema.Struct({ lines: Schema.Array(Schema.String) }),
    errors: [Full],
  },
});

function follows() {
  const opened = ({ id }: { readonly id: string }) =>
    Effect.map(State.memory(Devices.log, { lines: [id] }), (state) => ({ state }));
  implement(Devices, {
    log: (input) =>
      Effect.map(opened(input), ({ state }) => ({
        state,
        work: state.change((draft) => void draft.lines.push("more")),
      })),
  });
  // Its work's failures are its own, so they are declared too.
  implement(Devices, {
    log: (input) =>
      Effect.map(opened(input), ({ state }) => ({
        state,
        work: Effect.fail(new Full({ limit: 1 })),
      })),
  });
  implement(Devices, {
    // @ts-expect-error NotInErrors<"OTHER">: work that fails as its member doesn't declare
    log: (input) =>
      Effect.map(opened(input), ({ state }) => ({ state, work: Effect.fail(new Other()) })),
  });
  implement(Devices, {
    // @ts-expect-error OnlyInACall<"log">: a state with an input is no call
    log: (input) => Call.use(() => opened(input)),
  });
  implement(Devices, {
    // @ts-expect-error the state of another member
    log: () => Effect.map(State.memory(Notes.state, { notes: [] }), (state) => ({ state })),
  });
}

function FollowReads() {
  const log = useKeyedRead(Devices.log, { id: "pixel" });
  if (log.kind === "ready") expectTypeOf(log.value.lines).toEqualTypeOf<readonly string[]>();
  if (log.kind === "failed") expectTypeOf(log.problem).toEqualTypeOf<Full | MatterFailure>();
  // @ts-expect-error its input is required as declared
  useKeyedRead(Devices.log, { name: "pixel" });
}

// Read by the type check alone: none of these runs.
void [
  follows,
  FollowReads,
  contracts,
  viewRefs,
  calls,
  requirements,
  handlers,
  definitionFields,
  declarations,
  describers,
  WindowRefusals,
  testing,
];
