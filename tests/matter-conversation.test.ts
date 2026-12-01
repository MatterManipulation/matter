import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, onTestFinished, test } from "vitest";
import type { Computer } from "../src/contract/computers.ts";
import { type Connection, connections, ownConnection } from "../src/renderer/connections.ts";
import { matterOpensOn } from "../src/renderer/matter-conversation.ts";
import { connectionsAtom } from "../src/renderer/shell/registry.tsx";
import {
  conversationOn,
  conversationOpensAtom,
  SHOWN_NOW,
} from "../src/renderer/shell/settings.ts";
import { windowAreaAtom } from "../src/renderer/use-window-area.ts";
import { closed, EMPTY_AREA, opened, shownOn, started } from "../src/renderer/window-area.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { HERE, quarkWindow } from "./window-fixture.ts";

const STUDIO: Computer = {
  id: "00000000-0000-4000-8000-0000000000aa",
  name: "studio",
  icon: "desktop",
};
const MINI: Computer = {
  id: "00000000-0000-4000-8000-0000000000bb",
  name: "mini",
  icon: "desktop",
};

const own = () =>
  ownConnection(desktopBridge({ computer: { id: HERE, name: "mac", icon: "desktop" } }), undefined);

const remote = (computer: Computer): Connection => ({
  computer,
  matter: desktopBridge({ computer }),
  agent: undefined,
  base: `/computers/${computer.id}`,
  state: { kind: "live" },
});

const registryWith = (area: typeof EMPTY_AREA, held: ReturnType<typeof connections>) => {
  const registry = AtomRegistry.make({
    initialValues: [
      [windowAreaAtom, area],
      [connectionsAtom, held],
    ],
  });
  onTestFinished(() => registry.dispose());
  return registry;
};

test("closed and a Studio window in front opens Matter's conversation here", () => {
  const area = started([quarkWindow("board", 1, STUDIO.id)]);
  const held = connections(own(), [remote(STUDIO)]);
  expect(matterOpensOn(area, held)).toBe(HERE);

  const registry = registryWith(area, held);
  registry.set(conversationOpensAtom, SHOWN_NOW);
  expect(registry.get(windowAreaAtom).computers.conversation).toBe(HERE);
  expect(registry.get(windowAreaAtom).open).toContain("conversation");
});

test("open on Studio stays on Studio, in front or behind another window", () => {
  const openOnStudio = shownOn(opened(EMPTY_AREA, "conversation"), "conversation", STUDIO.id);
  const behindLocal = opened(openOnStudio, quarkWindow("board", 1, HERE));
  const held = connections(own(), [remote(STUDIO)]);

  expect(matterOpensOn(openOnStudio, held)).toBe(STUDIO.id);
  expect(matterOpensOn(behindLocal, held)).toBe(STUDIO.id);
  // Even while Studio isn't connected in this run, the open window stays on Studio.
  expect(matterOpensOn(behindLocal, connections(own(), []))).toBe(STUDIO.id);

  const registry = registryWith(behindLocal, held);
  registry.set(conversationOpensAtom, SHOWN_NOW);
  expect(registry.get(windowAreaAtom).computers.conversation).toBe(STUDIO.id);
});

test("closed after Studio was chosen opens Matter's conversation here again", () => {
  const openOnStudio = shownOn(opened(EMPTY_AREA, "conversation"), "conversation", STUDIO.id);
  const afterClose = closed(openOnStudio, "conversation", { shown: openOnStudio.open });
  const held = connections(own(), [remote(STUDIO)]);

  expect(afterClose.open).not.toContain("conversation");
  expect(afterClose.computers.conversation).toBe(STUDIO.id);
  expect(matterOpensOn(afterClose, held)).toBe(HERE);

  const registry = registryWith(afterClose, held);
  registry.set(conversationOpensAtom, SHOWN_NOW);
  expect(registry.get(windowAreaAtom).computers.conversation).toBe(HERE);
});

test("a phone keeps its computer, ignoring the quark window in front", () => {
  const held = connections(null, [remote(STUDIO), remote(MINI)]);

  // Unpinned, Mini's window in front: falls to the first computer on the roster.
  const unpinned = started([quarkWindow("board", 1, MINI.id)]);
  expect(matterOpensOn(unpinned, held)).toBe(STUDIO.id);

  // Pinned on Mini, closed and reopened with Studio's window in front: stays on Mini.
  const openOnMini = shownOn(opened(EMPTY_AREA, "conversation"), "conversation", MINI.id);
  const closedOnMini = opened(
    closed(openOnMini, "conversation", { shown: openOnMini.open }),
    quarkWindow("board", 1, STUDIO.id),
  );
  expect(matterOpensOn(closedOnMini, held)).toBe(MINI.id);

  const registry = registryWith(closedOnMini, held);
  registry.set(conversationOpensAtom, SHOWN_NOW);
  expect(registry.get(windowAreaAtom).computers.conversation).toBe(MINI.id);
});

test("a fix asked of Studio's quark names Studio and opens Studio's conversation", () => {
  const area = started([quarkWindow("board", 1, HERE)]);
  const held = connections(own(), [remote(STUDIO)]);
  const registry = registryWith(area, held);

  expect(conversationOn(registry, { computer: STUDIO.id })).toBe(STUDIO.id);
  registry.set(conversationOpensAtom, { computer: STUDIO.id });
  expect(registry.get(windowAreaAtom).computers.conversation).toBe(STUDIO.id);
  expect(registry.get(windowAreaAtom).open).toContain("conversation");
});
