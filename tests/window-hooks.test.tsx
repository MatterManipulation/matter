// @vitest-environment jsdom

// Named apart from the old useRead(load, deps), whose lint options biome.json still holds.
import { useAtomValue } from "@effect/atom-react/Hooks";
import type { QuarkWindowPort } from "@matter/ui/host";
import { QuarkWindowContext } from "@matter/ui/host";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { act, type ReactNode, Suspense, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { QuarkContribution } from "../src/renderer/quark-runtime.tsx";
import { type RunPort, windowPort } from "../src/renderer/window-port.ts";
import { CodedError } from "../src/sdk/coded-error.ts";
import type { QuarkClient, QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { WireFailure } from "../src/sdk/errors.ts";
import type { LiveFrame, LiveUpdate } from "../src/sdk/live-frame.ts";
import { defineService } from "../src/sdk/service.ts";
import { atomOf, bound } from "../src/sdk/window/atoms.ts";
import { useRead as useKeyedRead, useLive } from "../src/sdk/window/hooks.ts";
import { WAIT_SHOWN_AFTER_MS } from "../src/ui/shown-wait.ts";
import { oneScreen } from "./one-screen.ts";
import { waitingLines } from "./waiting-lines.ts";

const Marks = defineService("marks", {
  state: Schema.Struct({
    _tag: Schema.String,
    waiting: Schema.Boolean,
    "~effect/reactivity/AsyncResult": Schema.optional(Schema.Boolean),
  }),
});

/** A port whose state member has `value` at once. */
const portOf = (value: unknown): QuarkWindowPort => ({
  live: (_service, _member, listener) => {
    listener.value(value);
    return () => {};
  },
  call: async () => ({ ok: true }),
  changed: () => new Promise(() => {}),
});

test.each([
  ["a result's own fields", { _tag: "Initial", waiting: false }],
  [
    "Effect's own mark of a result",
    { _tag: "Failure", waiting: false, "~effect/reactivity/AsyncResult": true },
  ],
])("a state that carries %s is drawn as the state it is", async (_, value) => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const View = bound(function View() {
    const { _tag } = useLive(Marks.state);
    return <output>{_tag}</output>;
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <QuarkWindowContext.Provider value={portOf(value)}>
        <Suspense fallback={<p>Waiting</p>}>
          <View />
        </Suspense>
      </QuarkWindowContext.Provider>,
    );
  });
  expect(host.querySelector("output")?.textContent).toBe(value._tag);
  await act(async () => root.unmount());
});

const Counter = defineService("counter", {
  state: Schema.Struct({ n: Schema.Finite }),
  other: Schema.Struct({ label: Schema.String }),
});

/** What happened, by name, for a test to wait on: none sleeps or polls. */
function happenings() {
  const counts = new Map<string, number>();
  const waiting = new Set<() => void>();
  return {
    happened(name: string) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
      for (const check of [...waiting]) check();
    },
    /** Once `name` has happened `times` times. */
    until: (name: string, times = 1) =>
      new Promise<void>((resolve) => {
        const check = () => {
          if ((counts.get(name) ?? 0) < times) return;
          waiting.delete(check);
          resolve();
        };
        waiting.add(check);
        check();
      }),
  };
}

/** The end of this turn: what was already scheduled has run. */
const turn = () => new Promise((resolve) => setImmediate(resolve));

/** Once `host` shows exactly `text`. */
/** The waiting line the pane shows now, if any. */
const status = (host: HTMLElement) => waitingLines(host).find((line) => line.shown)?.text ?? null;
/** Once the pane shows the waiting line `text`. */
const saying = (host: HTMLElement, text: string) =>
  new Promise<void>((resolve) => {
    const check = () => {
      if (status(host) !== text) return;
      observer.disconnect();
      resolve();
    };
    const observer = new MutationObserver(check);
    observer.observe(host, { subtree: true, childList: true, attributes: true });
    check();
  });

const drawn = (host: HTMLElement, text: string) =>
  new Promise<void>((resolve) => {
    const check = () => {
      if (host.textContent !== text) return;
      observer.disconnect();
      resolve();
    };
    const observer = new MutationObserver(check);
    observer.observe(host, { childList: true, subtree: true, characterData: true });
    check();
  });

/** Main as the Counter's port reaches it: each state member the port asked
 * for, under the port's name for it, what it ended, and frames sent when the
 * test says, as a quark's arrive in turns of their own after the window drew. */
function main() {
  const listeners = new Set<(update: LiveUpdate) => void>();
  const asked: { member: string; watch: string; input?: unknown }[] = [];
  const ended: string[] = [];
  /** What reached main, in order. */
  const calls: string[] = [];
  /** Each loss the port offered Reload for. */
  const reloads: string[] = [];
  const events = happenings();
  const port = windowPort(
    {
      call: async () => ({ ok: true }),
      watch: async (_quark, _service, member, watch, _run, input) => {
        asked.push({ member, watch, ...(input === undefined ? {} : { input }) });
        calls.push(`watch ${watch}`);
        events.happened(`asked ${member}`);
        return { ok: true };
      },
      unwatch: async (_quark, watch) => {
        ended.push(watch);
        calls.push(`unwatch ${watch}`);
        events.happened("ended");
      },
      subscribeServices: (listener) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    },
    "counter",
    1,
    (why) => reloads.push(why),
  );
  /** Sends a frame of the latest subscription to `member`, or its loss. */
  const send = (member: string, update: LiveFrame | { lost: WireFailure }) => {
    const watch = asked.findLast((each) => each.member === member)?.watch;
    if (!watch) throw new Error(`${member} isn't followed`);
    const sent = { quarkId: "counter", watch, ...("lost" in update ? update : { frame: update }) };
    for (const listener of [...listeners]) listener(sent);
  };
  return { port, asked, ended, calls, reloads, events, send };
}

const descriptor: QuarkDescriptor = {
  manifest: {
    id: "counter",
    title: "Counter",
    version: "1",
    kit: "2026.11.30.05",
    icon: "icon.svg",
    description: "Counts",
    operations: [],
    window: { width: 400, height: 300 },
  },
  installation: "one",
  revision: "r1",
  enabled: true,
  status: "ready",
  run: 1,
  source: { kind: "folder", path: "/counter" },
  rendererUrl: "counter.js",
};

/** The Counter's window on `port`, drawing `View`, as Matter's page draws a
 * quark's window once its UI is bound to its run. */
const pane = (port: RunPort, View: () => ReactNode) => (
  <QuarkContribution
    descriptor={descriptor}
    runtime={{
      phase: "ready",
      ui: { url: "counter.js", module: { default: oneScreen({ View }) }, port },
      run: 1,
    }}
    client={{} as QuarkClient}
    mode="view"
    window="counter-1"
    onRenderError={() => {}}
    onReload={() => {}}
    onShown={() => {}}
    away={false}
  />
);

// As in Matter's page, where a frame arrives outside React's act queue and
// React retries a suspended view in a task of its own.
const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let root: Root | undefined;
function mount(view: ReactNode) {
  environment.IS_REACT_ACT_ENVIRONMENT = false;
  const host = document.createElement("div");
  root = createRoot(host);
  root.render(view);
  return host;
}
afterEach(() => {
  root?.unmount();
  root = undefined;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  vi.useRealTimers();
});

test("a view that reads a second state once the first arrived draws both, each asked of main once, though nothing read the first while the second was coming", async () => {
  const { port, asked, events, send } = main();
  // When a reader of a member lets go of it.
  const watched: RunPort = {
    ...port,
    live: (service, member, listener) => {
      const stop = port.live(service, member, listener);
      return () => {
        stop();
        events.happened(`let go of ${member}`);
      };
    },
  };
  // React suspends on the first state it reads, so the second is asked for
  // only once the first has arrived and the retry reads on.
  function Both() {
    const n = useLive(Counter.state).n;
    return <output>{`${n} ${useLive(Counter.other).label}`}</output>;
  }
  function Count() {
    return <span>{useLive(Counter.state).n}</span>;
  }
  const host = mount(
    pane(watched, () => (
      <>
        <Both />
        <Count />
      </>
    )),
  );
  await events.until("asked state");
  send("state", { seq: 0, value: { n: 7 } });
  await events.until("asked other");
  // The retry suspended again and React threw its readers away: no one
  // holds the first state, which changes meanwhile.
  await events.until("let go of state");
  send("state", { seq: 1, ops: [["s", ["n"], 8]] });
  expect(host.querySelector("output")).toBeNull();
  send("other", { seq: 0, value: { label: "eight" } });
  await drawn(host, "8 eight8");
  expect(asked.map((each) => each.member)).toEqual(["state", "other"]);
});

/** A thread's panel as Code's reads it: by the thread's ID, once. */
const Panels = defineService("panels", {
  standing: { input: { thread: Schema.String }, output: Schema.Null },
});

test("a read begun beside a view that waits for its states is asked of main once, though React retries that view at each state that arrives", async () => {
  const { port, events, send } = main();
  // What reached main of the read, and when React let go of what it began.
  const called: string[] = [];
  const counted: RunPort = {
    ...port,
    call: async (_service, member) => {
      called.push(member);
      return { ok: true, value: null };
    },
  };
  function Standing() {
    return <span>{useKeyedRead(Panels.standing, { thread: "t1" }).kind}</span>;
  }
  function Both() {
    const n = useLive(Counter.state).n;
    return <output>{`${n} ${useLive(Counter.other).label}`}</output>;
  }
  const host = mount(
    pane(counted, () => (
      <>
        <Standing />
        <Both />
      </>
    )),
  );
  // Each state arrives in a turn of its own, as a run's do over its port:
  // React retries the waiting view at each.
  await events.until("asked state");
  send("state", { seq: 0, value: { n: 7 } });
  await events.until("asked other");
  await turn();
  send("other", { seq: 0, value: { label: "eight" } });
  await drawn(host, "ready7 eight");
  expect(called).toEqual(["standing"]);
});

/** A view of the Panels' read that the test opens and closes in a pane that
 * stays, and a port that answers each call as the test says, ending it when
 * its caller stops waiting. */
function panelsRead() {
  const { port } = main();
  const calls: {
    readonly answer: (reply: { ok: true; value: null } | { ok: false; error: WireFailure }) => void;
    stopped: boolean;
  }[] = [];
  const answered = happenings();
  const scripted: RunPort = {
    ...port,
    call: (_service, _member, _input, signal) =>
      new Promise((resolve) => {
        const call = { answer: resolve, stopped: false };
        signal.addEventListener("abort", () => {
          call.stopped = true;
          answered.happened("stopped");
          resolve({ ok: false, error: { code: "ABORTED", message: "Stopped." } });
        });
        calls.push(call);
        answered.happened("called");
      }),
  };
  let shown = true;
  const heard = new Set<() => void>();
  const show = (now: boolean) => {
    shown = now;
    for (const hear of [...heard]) hear();
  };
  function Read() {
    const read = useKeyedRead(Panels.standing, { thread: "t1" });
    const last = "last" in read && read.last !== undefined ? " with last" : "";
    return <output>{`${read.kind}${last}`}</output>;
  }
  function View() {
    const open = useSyncExternalStore(
      (hear) => {
        heard.add(hear);
        return () => void heard.delete(hear);
      },
      () => shown,
    );
    return open ? <Read /> : <p>closed</p>;
  }
  return { port: scripted, calls, answered, show, View };
}

test("a read whose view a person closed and opened again at once asks the quark again, the answer before shown as last while it reads", async () => {
  const { port, calls, answered, show, View } = panelsRead();
  const host = mount(pane(port, () => <View />));
  await answered.until("called");
  calls[0]?.answer({ ok: true, value: null });
  await drawn(host, "ready");
  show(false);
  await drawn(host, "closed");
  show(true);
  await answered.until("called", 2);
  await drawn(host, "loading with last");
  calls[1]?.answer({ ok: true, value: null });
  await drawn(host, "ready");
  expect(calls).toHaveLength(2);
});

test("a read that failed, its view closed and opened again at once, tries again", async () => {
  const { port, calls, answered, show, View } = panelsRead();
  const host = mount(pane(port, () => <View />));
  await answered.until("called");
  calls[0]?.answer({ ok: false, error: { code: "NOT_NOW", message: "Not now." } });
  await drawn(host, "failed");
  show(false);
  await drawn(host, "closed");
  show(true);
  await answered.until("called", 2);
  calls[1]?.answer({ ok: true, value: null });
  await drawn(host, "ready");
});

test("a slow read whose last view a person closed is ended at once, not kept for a draw to come back", async () => {
  const { port, calls, answered, show, View } = panelsRead();
  const host = mount(pane(port, () => <View />));
  await answered.until("called");
  await drawn(host, "loading");
  show(false);
  await drawn(host, "closed");
  // Ended within a few turns, well inside the grace a discarded draw has.
  for (let at = 0; at < 20 && !calls[0]?.stopped; at++) await turn();
  expect(calls[0]?.stopped).toBe(true);
});

test("a state is followed until the last pane of its run unmounts, and the next pane follows it anew, from its own value", async () => {
  const { port, asked, ended, events, send } = main();
  const Count = () => <output>{useLive(Counter.state).n}</output>;
  const host = mount(pane(port, Count));
  await events.until("asked state");
  send("state", { seq: 0, value: { n: 1 } });
  await drawn(host, "1");
  root?.render(null);
  await events.until("ended");
  expect(ended).toEqual(asked.map((each) => each.watch));
  root?.render(pane(port, Count));
  await events.until("asked state", 2);
  // Nothing of the subscription before is drawn while the new one's value comes.
  expect(host.querySelector("output")).toBeNull();
  send("state", { seq: 0, value: { n: 2 } });
  await drawn(host, "2");
  expect(new Set(asked.map((each) => each.watch)).size).toBe(2);
});

test("a first value that arrives after the pane drew its wait is drawn in the turn it came, not when React next reveals a suspended view", async () => {
  const { port, events, send } = main();
  const host = mount(pane(port, () => <output>{useLive(Counter.state).n}</output>));
  // Asked during the render whose commit drew the wait.
  await events.until("asked state");
  send("state", { seq: 0, value: { n: 7 } });
  // React reveals a suspended view no sooner than 300 ms after its fallback
  // drew, when the retry is all there is to draw: an update of the pane's
  // own draws the value now.
  await turn();
  expect(host.textContent).toBe("7");
});

test("a window closed before its first value came leaves nothing followed", async () => {
  const { port, asked, ended, events } = main();
  mount(pane(port, () => <output>{useLive(Counter.state).n}</output>));
  await events.until("asked state");
  // Its view waited, and a view that waits listens to nothing: the state
  // goes with the pane, with no value sent.
  root?.render(null);
  await events.until("ended");
  expect(ended).toEqual(asked.map((each) => each.watch));
});

test("a window whose first state is late says its quark is starting once the wait lasts, and draws its view when the state comes", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { port, events, send } = main();
  const host = mount(pane(port, () => <output>{useLive(Counter.state).n}</output>));
  await events.until("asked state");
  // Its wait begins counting once the pane's effects have run, a turn after
  // the commit that drew it.
  await turn();
  vi.advanceTimersByTime(WAIT_SHOWN_AFTER_MS - 1);
  await turn();
  // Its room is kept, unseen and unsaid, until the wait has lasted.
  expect(status(host)).toBeNull();
  vi.advanceTimersByTime(1);
  await saying(host, "Starting Counter");
  send("state", { seq: 0, value: { n: 3 } });
  await drawn(host, "3");
});

test("a view that reads a state its quark doesn't have fails in its own place, and the binding isn't lost", async () => {
  const { port, reloads, events, send } = main();
  const host = mount(pane(port, () => <output>{useLive(Counter.state).n}</output>));
  await events.until("asked state");
  send("state", { lost: { code: "UNKNOWN_STATE", message: "The quark doesn't offer that data." } });
  await drawn(host, "Counter stopped working");
  expect(reloads).toEqual([]);
});

class NotReady extends CodedError<NotReady>()("DEVICE_NOT_READY", { message: "Not ready." }) {}
const Devices = defineService("devices", {
  log: {
    input: { id: Schema.String },
    state: Schema.Struct({ lines: Schema.Array(Schema.String) }),
    errors: [NotReady],
  },
});

/** A device's log as a view reads it, by the id `choose` sets. */
function deviceLog() {
  let id = "a";
  const heard = new Set<() => void>();
  const choose = (next: string) => {
    id = next;
    for (const hear of [...heard]) hear();
  };
  function Log() {
    const chosen = useSyncExternalStore(
      (hear) => {
        heard.add(hear);
        return () => void heard.delete(hear);
      },
      () => id,
    );
    const log = useKeyedRead(Devices.log, { id: chosen });
    const words =
      log.kind === "ready"
        ? log.value.lines.join(" ")
        : log.kind === "failed"
          ? `failed ${log.problem._tag} ${log.last?.lines.join(" ") ?? ""}`
          : log.kind;
    return (
      <>
        <output>{words}</output>
        <button type="button" onClick={log.again}>
          Again
        </button>
      </>
    );
  }
  return { choose, Log };
}

test("a state with an input read for A, B and C in quick turn is followed for C alone, though its pane stays mounted", async () => {
  const { port, asked, ended, events } = main();
  const { choose, Log } = deviceLog();
  mount(pane(port, () => <Log />));
  await events.until("asked log");
  choose("b");
  await events.until("asked log", 2);
  choose("c");
  await events.until("asked log", 3);
  await events.until("ended", 2);
  expect(asked.map((each) => each.input)).toEqual([{ id: "a" }, { id: "b" }, { id: "c" }]);
  expect(ended).toEqual(asked.slice(0, 2).map((each) => each.watch));
  await turn();
  expect(ended).toHaveLength(2);
});

test("a state with an input whose work failed shows why where its value was, offers no Reload, and Again follows it anew", async () => {
  const { port, asked, reloads, events, send } = main();
  const { Log } = deviceLog();
  const host = mount(pane(port, () => <Log />));
  await events.until("asked log");
  send("log", { seq: 0, value: { lines: ["boot"] } });
  await drawn(host, "bootAgain");
  send("log", { lost: { code: "DEVICE_NOT_READY", message: "Not ready." } });
  await drawn(host, "failed DEVICE_NOT_READY bootAgain");
  expect(reloads).toEqual([]);
  host.querySelector("button")?.click();
  await events.until("asked log", 2);
  expect(asked.map((each) => each.input)).toEqual([{ id: "a" }, { id: "a" }]);
});

test("a state with an input that fails again after Again still shows the last value it had", async () => {
  const { port, events, send } = main();
  const { Log } = deviceLog();
  const host = mount(pane(port, () => <Log />));
  await events.until("asked log");
  send("log", { seq: 0, value: { lines: ["boot"] } });
  await drawn(host, "bootAgain");
  send("log", { lost: { code: "DEVICE_NOT_READY", message: "Not ready." } });
  await drawn(host, "failed DEVICE_NOT_READY bootAgain");
  host.querySelector("button")?.click();
  await events.until("asked log", 2);
  send("log", { lost: { code: "DEVICE_NOT_READY", message: "Not ready." } });
  await drawn(host, "failed DEVICE_NOT_READY bootAgain");
});

/** A view composed over the state's atom, as an author can with `atomOf`. */
function Composed() {
  const tag = useAtomValue(Atom.map(atomOf(Devices.log, { id: "a" }), (result) => result._tag));
  return <span>{tag}</span>;
}

test("a reader composed over a state with an input's atom counts as a reader: one leaving beside it ends nothing", async () => {
  const { port, asked, ended, events } = main();
  const { Log } = deviceLog();
  let both = true;
  const host = () =>
    pane(port, () =>
      both ? (
        <>
          <Composed />
          <Log />
        </>
      ) : (
        <Composed />
      ),
    );
  environment.IS_REACT_ACT_ENVIRONMENT = false;
  root = createRoot(document.createElement("div"));
  root.render(host());
  await events.until("asked log");
  both = false;
  root.render(host());
  await turn();
  await turn();
  expect([asked.length, ended.length]).toEqual([1, 0]);
});

test("a state with an input ends shortly after its last reader has gone, and a reader after that opens it anew, its end at main first", async () => {
  const { port, asked, ended, calls, events } = main();
  const { Log } = deviceLog();
  environment.IS_REACT_ACT_ENVIRONMENT = false;
  root = createRoot(document.createElement("div"));
  const drawn = (shown: boolean) => root?.render(pane(port, () => (shown ? <Log /> : null)));
  drawn(true);
  await events.until("asked log");
  drawn(false);
  await events.until("ended");
  expect(ended).toEqual([asked[0]?.watch]);
  drawn(true);
  await events.until("asked log", 2);
  expect(calls).toEqual([
    `watch ${asked[0]?.watch}`,
    `unwatch ${asked[0]?.watch}`,
    `watch ${asked[1]?.watch}`,
  ]);
});

test("a state with an input whose view leaves and comes back at once keeps its follow", async () => {
  const { port, asked, ended, events } = main();
  const { Log } = deviceLog();
  environment.IS_REACT_ACT_ENVIRONMENT = false;
  root = createRoot(document.createElement("div"));
  const drawn = (shown: boolean) =>
    flushSync(() => root?.render(pane(port, () => (shown ? <Log /> : null))));
  drawn(true);
  await events.until("asked log");
  // The rule: work runs until shortly after its last reader has gone, so a
  // window that lays itself out again keeps its log or feed going.
  drawn(false);
  drawn(true);
  await turn();
  await turn();
  expect([asked.length, ended.length]).toEqual([1, 0]);
});
