import { expect, test } from "vitest";
import type { MatterState, QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { bindFixture } from "./fixture-client.ts";

/** A test's bridge whose `state()` answers when the test says, and which
 * records each watch it is asked to open and answers it with its first
 * frame, as main does. */
function slowBridge() {
  const listeners = new Set<Parameters<DesktopBridge["subscribeServices"]>[0]>();
  const answers: ((state: MatterState) => void)[] = [];
  const watched: string[] = [];
  let heard = () => {};
  /** Resolves once a watch has been asked for. */
  const firstWatch = new Promise<void>((resolve) => {
    heard = resolve;
  });
  const bridge = desktopBridge({
    state: () => new Promise<MatterState>((resolve) => answers.push(resolve)),
    subscribeServices: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    watch: async (quarkId, _service, member, watch) => {
      watched.push(member);
      heard();
      for (const listener of listeners)
        listener({ quarkId, watch, frame: { seq: 0, value: { state: "idle" } } });
      return { ok: true };
    },
  });
  const answer = (state: MatterState) => {
    for (const resolve of answers.splice(0)) resolve(state);
  };
  return { bridge, answer, watched, firstWatch };
}
const state: MatterState = {
  quarks: [{ manifest: { id: "host-quark" }, status: "ready", run: 1 } as QuarkDescriptor],
  permissions: { installations: {}, seeWindows: true },
  hostStatus: "ready",
};

test("a binding disposed while it reads Matter's state opens nothing when the state comes", async () => {
  const { bridge, answer, watched } = slowBridge();
  const fixture = bindFixture("host-quark", bridge);
  await fixture.dispose();
  answer(state);
  await fixture.ready();
  expect(watched).toEqual([]);
});

test("a binding turned off while it reads Matter's state opens nothing when the state comes", async () => {
  const { bridge, answer, watched } = slowBridge();
  const fixture = bindFixture("host-quark", bridge);
  await fixture.rebind(false);
  answer(state);
  await fixture.ready();
  expect(watched).toEqual([]);
});

test("a binding bound again while the first reads Matter's state opens one watch, its own", async () => {
  const { bridge, answer, watched, firstWatch } = slowBridge();
  const fixture = bindFixture("host-quark", bridge);
  await fixture.rebind(true);
  answer(state);
  // Both openings read the same answer, the stale one first.
  await firstWatch;
  expect(watched).toEqual(["status"]);
});
