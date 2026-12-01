import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, test } from "vitest";
import type { AgentBridge } from "../src/agent/bridge.ts";
import { type Connection, connections, ownConnection } from "../src/renderer/connections.ts";
import { choosingAtom } from "../src/renderer/shell/chooser.ts";
import { clientAtom } from "../src/renderer/shell/clients.ts";
import { everyQuarkAtom } from "../src/renderer/shell/matter-state.ts";
import { connectionsAtom, shellValues } from "../src/renderer/shell/registry.tsx";
import { windowAreaAtom } from "../src/renderer/use-window-area.ts";
import { started } from "../src/renderer/window-area.ts";
import type { MatterState, QuarkDescriptor } from "../src/sdk/contracts.ts";
import { quotesIn } from "../src/ui/conversation/outbox.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { HERE, quarkWindow } from "./window-fixture.ts";

const MATTER = { kind: "matter" } as const;

const STUDIO = {
  id: "00000000-0000-4000-8000-0000000000aa",
  name: "studio",
  icon: "desktop" as const,
};
const code: QuarkDescriptor = {
  manifest: {
    id: "code",
    title: "Code",
    version: "1",
    kit: "2026.11.30.05",
    icon: "i.svg",
    description: "",
    operations: [],
  },
  installation: "code-studio",
  revision: "r1",
  enabled: true,
  status: "ready",
  run: "none",
  source: { kind: "folder", path: "/code" },
};
const stateOf = (...quarks: QuarkDescriptor[]): MatterState => ({
  quarks,
  permissions: { installations: {}, seeWindows: true },
  hostStatus: "ready",
});
const settle = () => new Promise<void>((done) => setImmediate(done));

/** This computer, and the Studio holding Code, whose Matter pushes when the test says. */
function twoComputers() {
  let push: (state: MatterState) => void = () => {};
  const picked: string[] = [];
  const studio = desktopBridge({
    computer: STUDIO,
    state: async () => stateOf(code),
    subscribe: (listener) => {
      push = listener;
      return () => {};
    },
    pickFile: async () => {
      picked.push("studio");
      return "/on/studio";
    },
  });
  const here = desktopBridge();
  const elsewhere: Connection = {
    computer: STUDIO,
    matter: studio,
    agent: undefined,
    base: `/computers/${STUDIO.id}`,
    state: { kind: "live" },
  };
  const registry = AtomRegistry.make({ initialValues: shellValues(here, undefined, [elsewhere]) });
  registry.mount(everyQuarkAtom);
  return { registry, here, elsewhere, push: (state: MatterState) => push(state), picked };
}

test("a quark's client acts on its own computer, and says whether that computer went or the quark did", async () => {
  const { registry, here, push, picked } = twoComputers();
  await settle();
  const client = registry.get(clientAtom("code-studio"));
  // The person isn't at the Studio: Matter's own chooser lists its folders.
  const chosen = client.pickFile();
  const choosing = registry.get(choosingAtom);
  expect(choosing?.connection.computer).toEqual(STUDIO);
  choosing?.answer("/on/studio");
  await expect(chosen).resolves.toBe("/on/studio");
  expect(picked).toEqual([]);

  // The Studio's Code removed, or installed again, while the Studio is connected.
  push(stateOf());
  await settle();
  // A picker's failure is its promise's: a caller's `.catch` hears it.
  const gone = client.pickFile();
  expect(gone).toBeInstanceOf(Promise);
  await expect(gone).rejects.toMatchObject({ code: "QUARK_GONE" });

  // The Studio no longer connected: its computer is what went.
  push(stateOf(code));
  await settle();
  registry.set(connectionsAtom, connections(ownConnection(here, undefined)));
  await settle();
  await expect(client.showInFolder("/x")).rejects.toMatchObject({ code: "QUARK_NOT_REACHED" });
});

test("a hand-off to this computer's Code goes to its draft and brings this computer's Code forward, though the Studio's holds its first window", async () => {
  const hereCode: QuarkDescriptor = {
    ...code,
    manifest: { ...code.manifest, renderer: "ui.js", window: { width: 600, height: 400 } },
    installation: "code-here",
    rendererUrl: "/quarks/code/ui.js?revision=r1",
  };
  const here = desktopBridge({ state: async () => stateOf(hereCode) });
  const studio = desktopBridge({
    computer: STUDIO,
    state: async () => stateOf({ ...hereCode, installation: "code-studio" }),
  });
  const agent = {
    draftTarget: async () =>
      ({ kind: "quark", installation: "code-here", key: "builder" }) as const,
    attach: async () => {
      throw new Error("No images here");
    },
  } as unknown as AgentBridge;
  const elsewhere: Connection = {
    computer: STUDIO,
    matter: studio,
    agent: undefined,
    base: `/computers/${STUDIO.id}`,
    state: { kind: "live" },
  };
  const registry = AtomRegistry.make({
    initialValues: [
      ...shellValues(here, agent, [elsewhere]),
      [windowAreaAtom, started([quarkWindow("code", 1, STUDIO.id)])],
    ],
  });
  registry.mount(everyQuarkAtom);
  await settle();
  await registry
    .get(clientAtom("code-here"))
    .handToDraft({ to: "builder", items: [{ title: "Note", text: "Look at this" }] });
  const area = registry.get(windowAreaAtom);
  expect(area.active).toBe("quark:code#2");
  expect(area.computers["quark:code#2"]).toBe(HERE);
  expect(area.computers["quark:code"]).toBe(STUDIO.id);
});

test("a hand-off to Matter's own conversation from another computer's quark goes into that computer's Matter conversation, never this one's, and opens it there", async () => {
  const studioCode: QuarkDescriptor = { ...code, installation: "code-studio" };
  const studio = desktopBridge({ computer: STUDIO, state: async () => stateOf(studioCode) });
  const studioAgents = {
    draftTarget: async () => ({ kind: "matter" }) as const,
  } as unknown as AgentBridge;
  const elsewhere: Connection = {
    computer: STUDIO,
    matter: studio,
    agent: studioAgents,
    base: `/computers/${STUDIO.id}`,
    state: { kind: "live" },
  };
  const registry = AtomRegistry.make({
    initialValues: shellValues(desktopBridge(), undefined, [elsewhere]),
  });
  registry.mount(everyQuarkAtom);
  await settle();
  await registry
    .get(clientAtom("code-studio"))
    .handToDraft({ items: [{ title: "Note", text: "Look at this" }] });
  expect(quotesIn(STUDIO.id, MATTER)).toBe(1);
  expect(quotesIn(HERE, MATTER)).toBe(0);
  const area = registry.get(windowAreaAtom);
  expect(area.active).toBe("conversation");
  expect(area.computers.conversation).toBe(STUDIO.id);
});
