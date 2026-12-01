// @vitest-environment jsdom

import { RegistryContext, RegistryProvider } from "@effect/atom-react/RegistryContext";
import {
  CodedError,
  defineCommands,
  defineService,
  defineSettings,
  NotListed,
  Setting,
} from "@matter/sdk";
// Named apart from today's useRead(load, deps), whose lint options Biome holds
// until stage 2b replaces it.
import {
  useCall,
  useCommand,
  useRead as useKeyedRead,
  useLive,
  useSetting,
} from "@matter/sdk/window";
import { Button, ProblemNotice } from "@matter/ui";
import { type WindowFrame, WindowFrameContext } from "@matter/ui/host";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { act, Component, type ReactNode, Suspense, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { bindingAtom, problemOf, type WindowBinding } from "../src/sdk/window/atoms.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

class Full extends CodedError<Full>()("FULL", {
  message: "The list is full.",
  guidance: "Remove one first.",
}) {}

const Notes = defineService("notes", {
  state: Schema.Struct({ notes: Schema.Array(Schema.String), title: Schema.String }),
  add: { input: { text: Schema.String }, output: Schema.Int, errors: [Full] },
  find: { input: { query: Schema.String }, output: Schema.Array(Schema.String) },
  named: { input: { name: Schema.NonEmptyString }, output: Schema.String, errors: [Full] },
});
const settings = defineSettings({
  compact: Setting.toggle({ title: "Compact", help: "Fits more rows.", default: false }),
});
const commands = defineCommands({ focus: { title: "Search", keys: ["Mod+F"] } });

/** A run as the tests drive it: live values pushed, calls answered by hand. */
function fakeRun() {
  // Who follows the run's state, and its value once it has one, which a
  // follower that comes later hears at once, as a run's port gives it.
  const following = new Set<Parameters<WindowBinding["live"]>[1]>();
  let state: { value: unknown } | undefined;
  // Whoever waits on the state reads it again once it has a value.
  let arrived = () => {};
  let arrival = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const calls: {
    member: string;
    input: unknown;
    answer: Deferred.Deferred<unknown, unknown>;
    /** Settles once the call is interrupted. */
    interrupted: Promise<void>;
  }[] = [];
  const pressed = new Map<string, () => void>();
  const binding: WindowBinding = {
    follow: () => () => {},
    live: (_ref, hears) => {
      following.add(hears);
      if (state) hears.value(state.value);
      return () => void following.delete(hears);
    },
    call: (ref, input) =>
      Effect.suspend(() => {
        let interrupted = () => {};
        const call = {
          member: ref.member,
          input,
          answer: Effect.runSync(Deferred.make<unknown, unknown>()),
          interrupted: new Promise<void>((resolve) => {
            interrupted = resolve;
          }),
        };
        calls.push(call);
        return Deferred.await(call.answer).pipe(Effect.onInterrupt(() => Effect.sync(interrupted)));
      }) as never,
    setting: (_ref, hears) => {
      hears.value(true);
      return () => {};
    },
    setSetting: () => Effect.void,
    changed: () => arrival,
  };
  const callAt = (index: number) => {
    const call = calls[index];
    if (!call) throw new Error(`no call ${index} was made`);
    return call;
  };
  const frame: WindowFrame = {
    active: true,
    inSight: true,
    dialogs: null,
    sidebar: { collapsed: true, width: undefined, resize: () => {}, present: () => () => {} },
    endPanel: { collapsed: true, width: undefined, resize: () => {}, present: () => () => {} },
    showActions: () => () => {},
    showAsk: () => () => {},
    command: (key, run) => {
      pressed.set(key, run);
      return () => {
        pressed.delete(key);
      };
    },
  };
  return {
    frame,
    binding,
    calls,
    pressed,
    push: (value: unknown) =>
      act(async () => {
        state = { value };
        for (const hears of following) hears.value(value);
        const heard = arrived;
        arrival = new Promise<void>((resolve) => {
          arrived = resolve;
        });
        heard();
      }),
    answer: (index: number, value: unknown) =>
      act(async () => void Effect.runSync(Deferred.succeed(callAt(index).answer, value))),
    fail: (index: number, error: unknown) =>
      act(async () => void Effect.runSync(Deferred.fail(callAt(index).answer, error))),
  };
}

class Boundary extends Component<{ children: ReactNode }, { failed?: string }> {
  override state: { failed?: string } = {};
  static getDerivedStateFromError(error: unknown) {
    return { failed: (error as Error).message };
  }
  override render() {
    return this.state.failed ? <p>Reload: {this.state.failed}</p> : this.props.children;
  }
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function draw(run: ReturnType<typeof fakeRun>, view: ReactNode) {
  await act(async () =>
    root.render(
      <RegistryProvider initialValues={[[bindingAtom, run.binding]]}>
        <WindowFrameContext.Provider value={run.frame}>
          <Boundary>
            <Suspense fallback={<p>Matter's wait</p>}>{view}</Suspense>
          </Boundary>
        </WindowFrameContext.Provider>
      </RegistryProvider>,
    ),
  );
}

const button = (name: string) =>
  [...container.querySelectorAll("button")].find(
    (b) => b.textContent === name,
  ) as HTMLButtonElement;

test("a live value draws only once it has one, and a pick redraws only when it changes", async () => {
  const run = fakeRun();
  let draws = 0;
  function Title() {
    draws++;
    return <h1>{useLive(Notes.state, (state) => state.title)}</h1>;
  }
  await draw(run, <Title />);
  expect(container.textContent).toBe("Matter's wait");
  await run.push({ notes: [], title: "Groceries" });
  expect(container.querySelector("h1")?.textContent).toBe("Groceries");
  const before = draws;
  await run.push({ notes: ["milk"], title: "Groceries" });
  expect(draws).toBe(before);
  await run.push({ notes: ["milk"], title: "Shopping" });
  expect(container.querySelector("h1")?.textContent).toBe("Shopping");
});

function Add() {
  const add = useCall(Notes.add);
  const [answers, setAnswers] = useState<string[]>([]);
  return (
    <>
      <Button
        busy={add.busy}
        onClick={() =>
          add
            .run({ text: "milk" })
            .then((done) => setAnswers((a) => [...a, done.ok ? `#${done.value}` : "none"]))
        }
      >
        Add
      </Button>
      <output>{answers.join(",")}</output>
      <ProblemNotice problem={add.problem} />
    </>
  );
}

test("a call is busy until it settles, a press while busy runs nothing, and its focus stays", async () => {
  const run = fakeRun();
  await draw(run, <Add />);
  button("Add").focus();
  await act(async () => button("Add").click());
  expect(button("Add").getAttribute("aria-busy")).toBe("true");
  await act(async () => button("Add").click());
  expect(run.calls.map((c) => c.input)).toEqual([{ text: "milk" }]);
  expect(document.activeElement).toBe(button("Add"));
  await run.answer(0, 3);
  expect(button("Add").getAttribute("aria-busy")).toBeNull();
  expect(container.querySelector("output")?.textContent).toBe("#3");
});

/** A component that runs `Notes.add` for each of `texts` in one press, and
 * shows how each run ended, in the order they ended. */
function Presses({ texts, latest }: { texts: readonly string[]; latest?: true }) {
  const add = useCall(Notes.add, latest ? { latest } : undefined);
  const [answers, setAnswers] = useState<string[]>([]);
  const press = (text: string) =>
    add
      .run({ text })
      .then((done) =>
        setAnswers((a) => [
          ...a,
          `${text}: ${done.ok ? `#${done.value}` : (done.reason ?? done.problem._tag)}`,
        ]),
      );
  return (
    <>
      <Button busy={add.busy} onClick={() => texts.map(press)}>
        Press
      </Button>
      <output>{answers.join(", ")}</output>
    </>
  );
}

test("a second run while one runs starts nothing, and says it was busy", async () => {
  const run = fakeRun();
  await draw(run, <Presses texts={["one", "two"]} />);
  await act(async () => button("Press").click());
  await run.answer(0, 1);
  expect(run.calls.map((c) => c.input)).toEqual([{ text: "one" }]);
  expect(container.querySelector("output")?.textContent).toBe("two: busy, one: #1");
});

test("on a latest handle a new run takes the going one's place, which is interrupted and says so", async () => {
  const run = fakeRun();
  await draw(run, <Presses texts={["one", "two"]} latest />);
  await act(async () => button("Press").click());
  // The first call was made and then ended; only the second is waited on.
  expect(run.calls.map((c) => c.input)).toEqual([{ text: "one" }, { text: "two" }]);
  await run.calls[0]?.interrupted;
  expect(button("Press").getAttribute("aria-busy")).toBe("true");
  // An answer that still comes for the first changes nothing.
  await run.answer(0, 1);
  await run.answer(1, 2);
  expect(container.querySelector("output")?.textContent).toBe("one: interrupted, two: #2");
  expect(button("Press").getAttribute("aria-busy")).toBeNull();
});

test("a failed call shows its failure's words until the next run, and never rejects", async () => {
  const run = fakeRun();
  await draw(run, <Add />);
  await act(async () => button("Add").click());
  await run.fail(0, new Full());
  expect(container.querySelector("[role=alert]")?.textContent).toBe(
    "The list is full. Remove one first.",
  );
  expect(container.querySelector("output")?.textContent).toBe("none");
  await act(async () => button("Add").click());
  expect(container.querySelector("[role=alert]")).toBeNull();
});

test("a run resolves its own failure, which it keeps after the next run clears the handle's", async () => {
  const run = fakeRun();
  const ran: unknown[] = [];
  function Each() {
    const add = useCall(Notes.add);
    return (
      <>
        <button
          type="button"
          onClick={() => void add.run({ text: "milk" }).then((r) => ran.push(r))}
        >
          Add
        </button>
        <ProblemNotice problem={add.problem} />
      </>
    );
  }
  await draw(run, <Each />);
  await act(async () => button("Add").click());
  await run.fail(0, new Full());
  await act(async () => button("Add").click());
  // The handle's problem went with the next run; the first run still has its own.
  expect(container.querySelector("[role=alert]")).toBeNull();
  await run.answer(1, 2);
  expect(ran).toEqual([
    { ok: false, problem: expect.objectContaining({ _tag: "FULL" }) },
    { ok: true, value: 2 },
  ]);
});

test("leaving the component interrupts its run, which says so", async () => {
  const run = fakeRun();
  const ran: unknown[] = [];
  function Leaving() {
    const add = useCall(Notes.add);
    return (
      <button type="button" onClick={() => void add.run({ text: "milk" }).then((r) => ran.push(r))}>
        Add
      </button>
    );
  }
  await draw(run, <Leaving />);
  await act(async () => button("Add").click());
  // The page's registry stays; only the component goes.
  await draw(run, <p>gone</p>);
  // Never settles, and the test times out, unless the run is interrupted.
  await run.calls[0]?.interrupted;
  expect(ran).toEqual([{ ok: false, reason: "interrupted" }]);
});

test("a read is idle without input, loads, is ready, and reads again on again()", async () => {
  const run = fakeRun();
  function Find({ query }: { query?: string }) {
    const found = useKeyedRead(Notes.find, query === undefined ? undefined : { query });
    return (
      <>
        <p>{found.kind === "ready" ? found.value.join(",") : found.kind}</p>
        <button type="button" onClick={found.again}>
          Again
        </button>
      </>
    );
  }
  await draw(run, <Find />);
  expect(container.querySelector("p")?.textContent).toBe("idle");
  await draw(run, <Find query="mi" />);
  expect(container.querySelector("p")?.textContent).toBe("loading");
  await run.answer(0, ["milk"]);
  expect(container.querySelector("p")?.textContent).toBe("milk");
  await act(async () => button("Again").click());
  expect(run.calls.map((c) => c.input)).toEqual([{ query: "mi" }, { query: "mi" }]);
});

test("a keyed read sends an input its schema refuses as it is, and shows the failure its run answers", async () => {
  const run = fakeRun();
  function Named() {
    const found = useKeyedRead(Notes.named, { name: "" });
    return <p>{found.kind === "failed" ? found.problem._tag : found.kind}</p>;
  }
  await draw(run, <Named />);
  // Main checks every input and says why it refuses one: the window's own
  // schema isn't a second judge whose refusal reads as a bug.
  expect(run.calls.map((call) => call.input)).toEqual([{ name: "" }]);
  await run.fail(0, new Full());
  expect(container.querySelector("p")?.textContent).toBe("FULL");
});

test("a setting reads its value; a window command runs its latest handler while mounted", async () => {
  const run = fakeRun();
  function Page({ word }: { word: string }) {
    const [compact] = useSetting(settings.compact);
    const [said, setSaid] = useState("");
    useCommand(commands.focus, () => setSaid(word));
    return (
      <p>
        {String(compact)} {said}
      </p>
    );
  }
  await draw(run, <Page word="first" />);
  await draw(run, <Page word="second" />);
  await act(async () => run.pressed.get("focus")?.());
  expect(container.querySelector("p")?.textContent).toBe("true second");
  await act(async () => root.render(<p>gone</p>));
  expect(run.pressed.has("focus")).toBe(false);
});

test("a live value that fails goes to Matter's boundary", async () => {
  const run = fakeRun();
  run.binding = {
    ...run.binding,
    live: (_ref, hears) => {
      hears.lost(new Full() as never);
      return () => {};
    },
  };
  function Title() {
    return <h1>{useLive(Notes.state).title}</h1>;
  }
  await draw(run, <Title />);
  expect(container.textContent).toBe("Reload: The list is full.");
});

test("a call or setting that answers at once lets go of its run", async () => {
  const run = fakeRun();
  run.binding = { ...run.binding, call: () => Effect.succeed(5) as never };
  const registry = AtomRegistry.make({ initialValues: [[bindingAtom, run.binding]] });
  let set: ((value: boolean) => Promise<unknown>) | undefined;
  function Page() {
    const add = useCall(Notes.add);
    [, set] = useSetting(settings.compact);
    return (
      <Button busy={add.busy} onClick={() => add.run({ text: "milk" })}>
        Add
      </Button>
    );
  }
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={registry}>
        <Suspense fallback={null}>
          <WindowFrameContext.Provider value={run.frame}>
            <Page />
          </WindowFrameContext.Provider>
        </Suspense>
      </RegistryContext.Provider>,
    ),
  );
  const held = registry.getNodes().size;
  await act(async () => button("Add").click());
  expect(await act(async () => set?.(true))).toBeUndefined();
  expect([registry.getNodes().size, button("Add").getAttribute("aria-busy")]).toEqual([held, null]);
});

test("a window's problem is the declared failure, a bug's for a defect beside one, and none for an interrupt", () => {
  const declared = new Full();
  expect(problemOf(Cause.fail(declared))).toBe(declared);
  expect(
    problemOf(Cause.combine(Cause.fail(declared), Cause.die(new Error("finalizer")))),
  ).toMatchObject({
    _tag: "UNEXPECTED",
  });
  expect(problemOf(Cause.interrupt())).toBeUndefined();
});

test("one input read in two key orders is one read", async () => {
  const run = fakeRun();
  function Pair() {
    const first = useKeyedRead(Notes.find, { query: "mi", limit: 5 } as never);
    const second = useKeyedRead(Notes.find, { limit: 5, query: "mi" } as never);
    return <p>{`${first.kind} ${second.kind}`}</p>;
  }
  await draw(run, <Pair />);
  expect(run.calls).toHaveLength(1);
  await run.answer(0, ["milk"]);
  expect(container.querySelector("p")?.textContent).toBe("ready ready");
});

test("a read again says it loads with the last value beside it, and failed with it after", async () => {
  const run = fakeRun();
  function Find() {
    const found = useKeyedRead(Notes.find, { query: "mi" });
    const last = "last" in found && found.last ? ` (last ${found.last.join(",")})` : "";
    return (
      <>
        <p>{`${found.kind}${found.kind === "failed" ? ` ${found.problem._tag}` : ""}${last}`}</p>
        <button type="button" onClick={found.again}>
          Again
        </button>
      </>
    );
  }
  await draw(run, <Find />);
  await run.answer(0, ["milk"]);
  await act(async () => button("Again").click());
  expect(container.querySelector("p")?.textContent).toBe("loading (last milk)");
  await run.fail(1, new Full());
  expect(container.querySelector("p")?.textContent).toBe("failed FULL (last milk)");
});

test("a call's problem is its method's: a component calling another method shows none", async () => {
  const run = fakeRun();
  function Either({ method }: { method: typeof Notes.add | typeof Notes.find }) {
    const call = useCall(method as typeof Notes.add);
    return (
      <>
        <Button onClick={() => call.run({ text: "milk" })}>Run</Button>
        <ProblemNotice problem={call.problem} />
      </>
    );
  }
  await draw(run, <Either method={Notes.add} />);
  await act(async () => button("Run").click());
  await run.fail(0, new Full());
  expect(container.querySelector("[role=alert]")).not.toBeNull();
  await draw(run, <Either method={Notes.find} />);
  expect(container.querySelector("[role=alert]")).toBeNull();
});

test("a setting's write that fails answers its failure", async () => {
  const run = fakeRun();
  run.binding = {
    ...run.binding,
    setSetting: () => Effect.fail(new NotListed({ field: "settings", key: "compact" })),
  };
  let set: ((value: boolean) => Promise<{ readonly _tag: string } | undefined>) | undefined;
  function Page() {
    [, set] = useSetting(settings.compact);
    return null;
  }
  await draw(run, <Page />);
  expect(await act(async () => set?.(true))).toMatchObject({ _tag: "NOT_LISTED" });
});
