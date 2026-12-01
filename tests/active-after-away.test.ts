// What home lists of a computer's work as that computer comes back: nothing
// it said before it went is drawn as work until it answers again.
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, test } from "vitest";
import type { QuarkAgentActivity } from "../src/agent/bridge.ts";
import type { AgentView } from "../src/agent/view.ts";
import type { Connection } from "../src/renderer/connections.ts";
import { activeAtom } from "../src/renderer/shell/notices.ts";
import { connectionsAtom } from "../src/renderer/shell/registry.tsx";
import { sessionOn, viewOf } from "./agent-store-fixture.tsx";
import { agentBridge, desktopBridge } from "./bridge-fixture.ts";

const STUDIO = {
  id: "00000000-0000-4000-8000-0000000000aa",
  name: "studio",
  icon: "desktop" as const,
};
const turns = () => new Promise((done) => setTimeout(done, 0));

/** Matter's agent on Studio, its view `view` once it answers. */
const reaching = (view: Promise<AgentView>, state: Connection["state"]): Connection => ({
  computer: STUDIO,
  matter: desktopBridge({}),
  agent: agentBridge({ view: () => view, subscribe: () => () => {} }),
  base: `/computers/${STUDIO.id}`,
  state,
});
const working = (state: "connecting" | "working", since: number) =>
  viewOf({ session: sessionOn("claude", { running: true, activity: { state, since } }) });

test("back from away, home lists none of the work the computer said before it went until it answers again, then what it says now", async () => {
  const registry = AtomRegistry.make();
  const unmount = registry.mount(activeAtom);
  const listed = () => registry.get(activeAtom).map(({ name, state }) => [name, state]);
  // Connecting since fifteen minutes ago, when it went.
  const before = reaching(Promise.resolve(working("connecting", Date.now() - 15 * 60_000)), {
    kind: "live",
  });
  registry.set(connectionsAtom, { here: null, all: [before] });
  await turns();
  expect(listed()).toEqual([["Matter", "connecting"]]);
  registry.set(connectionsAtom, { here: null, all: [{ ...before, state: { kind: "away" } }] });
  expect(listed()).toEqual([]);
  // Back over a new connection, which hasn't answered yet.
  let answer: (view: AgentView) => void = () => {};
  const back = reaching(new Promise((done) => (answer = done)), { kind: "live" });
  registry.set(connectionsAtom, { here: null, all: [back] });
  await turns();
  expect(listed()).toEqual([]);
  answer(working("working", Date.now()));
  await turns();
  expect(listed()).toEqual([["Matter", "working"]]);
  unmount();
});

/** A quark's agent at work on Studio, as its activity says it. */
const quarkAtWork = (name: string): QuarkAgentActivity => ({
  owner: { kind: "quark", installation: "code", key: name, record: "r".repeat(32) },
  quark: { id: "code", title: "Code" },
  name,
  engine: "claude",
  activity: { state: "working", since: Date.now() },
});
/** Matter's agent and quarks' agents on Studio, each feed answering when it does. */
const reachingBoth = (
  view: Promise<AgentView>,
  activity: Promise<QuarkAgentActivity[]>,
  state: Connection["state"],
): Connection => ({
  ...reaching(view, state),
  agent: agentBridge({
    view: () => view,
    subscribe: () => () => {},
    quarkActivity: { snapshot: () => activity, subscribe: () => () => {} },
  }),
});

test("back from away, a quark's work waits for its own feed's answer: a quick view doesn't bring back what it said before, a late view doesn't hide what it says now", async () => {
  const registry = AtomRegistry.make();
  const unmount = registry.mount(activeAtom);
  const listed = () => registry.get(activeAtom).map(({ name }) => name);
  const idle = Promise.resolve(viewOf({ session: null }));
  const before = reachingBoth(idle, Promise.resolve([quarkAtWork("Old thread")]), {
    kind: "live",
  });
  registry.set(connectionsAtom, { here: null, all: [before] });
  await turns();
  expect(listed()).toContain("Code · Old thread");
  registry.set(connectionsAtom, { here: null, all: [{ ...before, state: { kind: "away" } }] });
  // Back: Matter's view answers at once, the quarks' activity not yet.
  let activityNow: (activity: QuarkAgentActivity[]) => void = () => {};
  const back = reachingBoth(idle, new Promise((done) => (activityNow = done)), { kind: "live" });
  registry.set(connectionsAtom, { here: null, all: [back] });
  await turns();
  expect(listed()).toEqual([]);
  activityNow([quarkAtWork("New thread")]);
  await turns();
  expect(listed()).toEqual(["Code · New thread"]);
  // Again, the view late this time: the quarks' fresh work shows.
  registry.set(connectionsAtom, { here: null, all: [{ ...back, state: { kind: "away" } }] });
  const late = reachingBoth(new Promise(() => {}), Promise.resolve([quarkAtWork("Fresh")]), {
    kind: "live",
  });
  registry.set(connectionsAtom, { here: null, all: [late] });
  await turns();
  expect(listed()).toEqual(["Code · Fresh"]);
  unmount();
});
