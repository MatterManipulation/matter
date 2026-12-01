// A read a push carries, as a page reaches a computer over a real socket at
// 127.0.0.1: the client keeps it current from its first frame on, whether or
// not anything listens. It waits on events alone: a reply.
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, onTestFinished, test, vi } from "vitest";
import type { AgentBridge } from "../src/agent/bridge.ts";
import type { Connections } from "../src/door/connections.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { deviceOf } from "../src/renderer/bridges.ts";
import { connect } from "../src/renderer/connect.ts";
import { type Connection, connections } from "../src/renderer/connections.ts";
import { settled } from "../src/renderer/shell/main.ts";
import {
  agentPreferencesAtom,
  keepAgentPreferencesAtom,
} from "../src/renderer/shell/preferences.ts";
import { connectionsAtom, deviceAtom } from "../src/renderer/shell/registry.tsx";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import {
  type AgentPreferences,
  type AgentPreferencesSnapshot,
  favouritesToggled,
  preference,
  withPreference,
} from "../src/sdk/preferences.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { served } from "./served-door.ts";

const MAC = { id: "00000000-0000-4000-8000-0000000000bb", name: "mac", icon: "desktop" as const };
const opus = { engine: "claude", model: "opus", name: "Opus" } as const;
const gpt = { engine: "codex", model: "gpt-6", name: "GPT-6" } as const;
const haiku = { engine: "claude", model: "haiku", name: "Haiku" } as const;
const kept = (preferences: AgentPreferences): AgentPreferencesSnapshot => ({
  ok: true,
  preferences,
});

/** The Mac's Matter on a socket, its agents' stars as its first frame says,
 * and a page's bridges over it. `push` tells every connection a newer record;
 * `heard` returns once every frame sent before it has reached the page. */
async function theMac() {
  const door = makeDoor<Connections>(() => {});
  const saves: AgentPreferences[] = [];
  door.read("matter.agentPreferences.snapshot", Effect.succeed(kept({ favourites: [opus] })));
  door.read("matter.computer", Effect.succeed(MAC));
  door.answer("matter.agentPreferences.save", (next) => Effect.sync(() => void saves.push(next)));
  door.answer("matter.pickFile", () => Effect.succeed(null));
  const { start, open, connections: theirs } = await served(door);
  const page = {} as Window;
  vi.stubGlobal("window", page);
  onTestFinished(() => void vi.unstubAllGlobals());
  const given = start();
  await connect(open(given), given);
  return {
    matter: page.matter as DesktopBridge,
    agent: page.matterAgent as AgentBridge,
    saves,
    push: (snapshot: AgentPreferencesSnapshot) =>
      void theirs.everyone("matter.agentPreferences.onChange", snapshot),
    heard: () => page.matter.pickFile(),
  };
}

test("a read its push carries is what a reader made later sees, though nothing listened as it came", async () => {
  const mac = await theMac();
  mac.push(kept({ favourites: [opus, gpt] }));
  await mac.heard();
  expect(mac.matter.agentPreferences.snapshot).toEqual(kept({ favourites: [opus, gpt] }));
});

test("a star saved from a window of a computer opened late keeps a star made there meanwhile, and a rename takes nothing back", async () => {
  const mac = await theMac();
  // Starred on the Mac while no window of it was open here.
  mac.push(kept({ favourites: [opus, gpt] }));
  await mac.heard();
  const reached: Connection = {
    computer: MAC,
    matter: mac.matter,
    agent: mac.agent,
    base: `/computers/${MAC.id}`,
    state: { kind: "live" },
  };
  const registry = AtomRegistry.make({
    initialValues: [
      [deviceAtom, deviceOf(desktopBridge(), undefined)],
      [connectionsAtom, connections(null, [reached])],
    ],
  });
  const record = agentPreferencesAtom(MAC.id);
  registry.mount(record);
  expect(registry.get(record)).toEqual({ favourites: [opus, gpt] });
  // The Mac renamed: its connection is made anew, over the same socket.
  registry.set(
    connectionsAtom,
    connections(null, [{ ...reached, computer: { ...MAC, name: "studio" } }]),
  );
  expect(registry.get(record)).toEqual({ favourites: [opus, gpt] });
  // A star from the window opened now, as the picker makes it.
  const now = registry.get(record) ?? {};
  const starred = favouritesToggled(preference(now, "favourites"), haiku);
  expect(
    await settled(
      registry.get(keepAgentPreferencesAtom(MAC.id))(withPreference(now, "favourites", starred)),
    ),
  ).toBeUndefined();
  expect(mac.saves).toEqual([{ favourites: [opus, gpt, haiku] }]);
});
