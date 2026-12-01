// @vitest-environment jsdom
// A call that outlives the part that made it (`useLastingCall`), bound to
// the `on` it was made for, not to a run: one function for the page's life
// for its `on` and method, sent to the run there is now, waiting while its
// computer is away or its quark between runs and going once there is one,
// never sent twice by the kit. It answers one of three, told apart by
// `outcome`: answered (done, or the method's declared failure), notRun
// (surely not, and waiting won't change it) or unknown (it may have run),
// by the marks Matter sets where it raises a failure, never by its code.

import { type QuarkRuns, QuarkRunsContext, QuarkWindowContext } from "@matter/ui/host";
import * as Schema from "effect/Schema";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { windowPort } from "../src/renderer/window-port.ts";
import { CodedError } from "../src/sdk/coded-error.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { INTERRUPTED } from "../src/sdk/problems.ts";
import { defineService } from "../src/sdk/service.ts";
import { bound } from "../src/sdk/window/atoms.ts";
import { On } from "../src/sdk/window/everywhere.tsx";
import { type Lasted, type LastingCall, useLastingCall } from "../src/sdk/window/lasting.ts";
import { testFailure, testPeers, testWindowPort } from "../src/testing/index.ts";
import { internalPortOf } from "../src/testing/window-port.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class Full extends CodedError<Full>()("BOARD_FULL", { message: "The board is full." }) {}

const Board = defineService("board", {
  save: {
    input: { edits: Schema.Finite },
    output: Schema.Struct({ saved: Schema.Finite }),
    errors: [Full],
  },
});

type Save = LastingCall<{ edits: number }, { readonly saved: number }, Full>;
type Sent = Promise<Lasted<{ readonly saved: number }, Full>>;

let root: Root;
beforeEach(() => {
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
});

/** A part that hands the test each `save` it was given, sending once as it
 * is drawn where the test takes what it sent. */
function Saver({ saves, sent }: { saves: Save[]; sent?: Sent[] }) {
  const save = useLastingCall(Board.save);
  saves.push(save);
  if (sent?.length === 0) sent.push(save({ edits: 3 }));
  return <p>editing</p>;
}

const drawn = (page: ReactNode) => act(async () => root.render(page));

test("outside Matter, a lasting call held as its part goes still reaches its run, and answers what the run said", async () => {
  const run = testWindowPort();
  run.on(Board.save, () => ({ saved: 3 }));
  const release = run.hold(Board.save);
  const sent: Sent[] = [];
  const saves: Save[] = [];
  const Editor = bound(Saver);
  const page = (
    <QuarkWindowContext.Provider value={internalPortOf(run)}>
      <Editor saves={saves} sent={sent} />
    </QuarkWindowContext.Provider>
  );
  await drawn(page);
  await drawn(page);
  expect(new Set(saves).size).toBe(1);
  await act(async () => root.unmount());
  await act(async () => release());
  expect(run.calls).toEqual([{ service: "board", member: "save", input: { edits: 3 } }]);
  expect(await sent[0]).toEqual({ outcome: "answered", ok: true, value: { saved: 3 } });
});

test("a call its run's port cut under way may have run", async () => {
  const signals: AbortSignal[] = [];
  const bridge = {
    call: (_quark: string, _call: unknown, signal: AbortSignal) => {
      signals.push(signal);
      return new Promise((resolve) =>
        signal.addEventListener("abort", () => resolve({ ok: false, error: INTERRUPTED }), {
          once: true,
        }),
      );
    },
    watch: async () => ({ ok: true }),
    unwatch: async () => {},
    subscribeServices: () => () => {},
  } as unknown as Pick<DesktopBridge, "call" | "watch" | "unwatch" | "subscribeServices">;
  const port = windowPort(bridge, "board", 1, () => {});
  const sent: Sent[] = [];
  const Editor = bound(Saver);
  await drawn(
    <QuarkWindowContext.Provider value={port}>
      <Editor saves={[]} sent={sent} />
    </QuarkWindowContext.Provider>,
  );
  await act(async () => root.unmount());
  expect(signals.map((signal) => signal.aborted)).toEqual([false]);
  await act(async () => port.dispose());
  expect(await sent[0]).toEqual({
    outcome: "unknown",
    problem: expect.objectContaining({ _tag: "ABORTED", message: INTERRUPTED.message }),
  });
});

/** The Mac's window, with a Saver drawn under the Studio's `On`. */
const onStudio = (
  studio: ReturnType<typeof testWindowPort>,
  props: { saves: Save[]; sent?: Sent[] },
) => {
  const computers = testPeers([
    { name: "mac", port: testWindowPort() },
    { name: "studio", port: studio },
  ]);
  return {
    computers,
    page: (shown = true) =>
      computers.window(
        shown ? (
          <On on={"studio" as never}>
            <Saver {...props} />
          </On>
        ) : null,
      ).element,
  };
};

test("made while its computer is away, a lasting call waits, and goes once it is back, once", async () => {
  // The window's own computer away: its window stays drawn, as another's `On` doesn't.
  const mac = testWindowPort();
  mac.on(Board.save, () => ({ saved: 3 }));
  const sent: Sent[] = [];
  const computers = testPeers([
    { name: "mac", port: mac },
    { name: "studio", port: testWindowPort() },
  ]);
  const back = computers.away("mac");
  await drawn(computers.window(<Saver saves={[]} sent={sent} />).element);
  // The part goes before its computer is back: its save waits all the same.
  await drawn(computers.window(null).element);
  expect(mac.calls).toEqual([]);
  await act(async () => back());
  expect(mac.calls).toEqual([{ service: "board", member: "save", input: { edits: 3 } }]);
  expect(await sent[0]).toEqual({ outcome: "answered", ok: true, value: { saved: 3 } });
});

test("refused as surely not run and able to go later, it waits for the page's next change and goes once, the same function all along", async () => {
  let refusals = 1;
  const studio = testWindowPort();
  studio.on(Board.save, () => {
    if (refusals-- > 0) {
      throw testFailure({
        code: "QUARK_NOT_RUNNING",
        message: "Board has started again since.",
        detail: { notNow: true },
      });
    }
    return { saved: 3 };
  });
  const sent: Sent[] = [];
  const saves: Save[] = [];
  const { computers, page } = onStudio(studio, { saves, sent });
  await drawn(page());
  // Nothing changed on the page: it doesn't send again.
  await act(async () => {});
  expect(studio.calls).toHaveLength(1);
  await act(async () => computers.away("studio")());
  expect(studio.calls).toHaveLength(2);
  expect(await sent[0]).toEqual({ outcome: "answered", ok: true, value: { saved: 3 } });
  await drawn(page());
  expect(new Set(saves).size).toBe(1);
});

test("the method's own failure is answered; one Matter marks as maybe run is unknown; any other of Matter's didn't run, sent once", async () => {
  const problems = [
    { code: "BOARD_FULL", message: "The board is full." },
    {
      code: "QUARK_TIMEOUT",
      message: "It ran past its time.",
      detail: { mayHaveRun: true },
    },
    { code: "INVALID_INPUT", message: "edits: Expected a number" },
  ];
  const studio = testWindowPort();
  studio.on(Board.save, () => {
    const next = problems.shift();
    if (next) throw testFailure(next);
    return { saved: 0 };
  });
  const saves: Save[] = [];
  const { page } = onStudio(studio, { saves });
  await drawn(page());
  const save = saves[0];
  if (!save) throw new Error("no save");
  expect(await save({ edits: 1 })).toEqual({
    outcome: "answered",
    ok: false,
    problem: expect.objectContaining({ _tag: "BOARD_FULL" }),
  });
  expect(await save({ edits: 2 })).toEqual({
    outcome: "unknown",
    problem: expect.objectContaining({ _tag: "QUARK_TIMEOUT" }),
  });
  expect(await save({ edits: 3 })).toEqual({
    outcome: "notRun",
    problem: expect.objectContaining({ _tag: "INVALID_INPUT" }),
  });
  expect(studio.calls).toHaveLength(3);
});

test("one whose computer's quark the page no longer holds, or holds at another revision, didn't run, never sent", async () => {
  const port = testWindowPort();
  const rawPort = internalPortOf(port);
  let revision = "r1";
  let held = true;
  const changes = new Set<() => void>();
  const runs: QuarkRuns = {
    nameOf: () => "studio",
    runOf: () =>
      !held
        ? { kind: "gone" }
        : revision === "r1"
          ? { kind: "waiting", revision }
          : { kind: "reached", port: rawPort, revision },
    subscribe: (changed) => {
      changes.add(changed);
      return () => void changes.delete(changed);
    },
  };
  const saves: Save[] = [];
  const Editor = bound(Saver);
  await drawn(
    <QuarkRunsContext.Provider value={runs}>
      <QuarkWindowContext.Provider
        value={{
          ...rawPort,
          computer: { on: "studio", name: "studio", icon: "desktop", here: false },
        }}
      >
        <Editor saves={saves} sent={[]} />
      </QuarkWindowContext.Provider>
    </QuarkRunsContext.Provider>,
  );
  const save = saves[0];
  if (!save) throw new Error("no save");
  // Made at r1 while waiting; the quark there is updated before it is back.
  const updated = save({ edits: 1 });
  revision = "r2";
  for (const changed of [...changes]) changed();
  expect(await updated).toEqual({
    outcome: "notRun",
    problem: expect.objectContaining({ _tag: "NEVER_SENT" }),
  });
  held = false;
  expect(await save({ edits: 2 })).toEqual({
    outcome: "notRun",
    problem: expect.objectContaining({ _tag: "NEVER_SENT" }),
  });
  expect(port.calls).toEqual([]);
});
