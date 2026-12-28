// The Mac's window holding a Studio that goes away and comes back, told to the
// page as the reach tells it.
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, useContext } from "react";
import type { AgentBridge, QuarkAgentWaiting } from "../src/agent/bridge.ts";
import type { ComputersView } from "../src/contract/computers.ts";
import { MatterWorkspace } from "../src/renderer/App.tsx";
import { deviceOf } from "../src/renderer/bridges.ts";
import { type Connection, connections, ownConnection } from "../src/renderer/connections.ts";
import { notSent } from "../src/renderer/reach.ts";
import { factsAtom } from "../src/renderer/shell/computers.ts";
import { connectionsAtom, ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { windowAreaAtom } from "../src/renderer/use-window-area.ts";
import { opened, started, type WindowArea } from "../src/renderer/window-area.ts";
import type { MatterState, QuarkDescriptor, QuarkUiModule } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { INSTALLED, sessionOn, viewOf } from "./agent-store-fixture.tsx";
import { agentBridge, desktopBridge, matterConversation, noSchedules } from "./bridge-fixture.ts";
import { root } from "./page-root.ts";
import { HERE } from "./window-fixture.ts";

export const STUDIO = {
  id: "00000000-0000-4000-8000-0000000000aa",
  name: "studio",
  icon: "desktop" as const,
};

/**
 * The Studio's Matter, its conversation and what its builder asks, and the
 * page's connections to it: each `connection()` a new one, with bridges of
 * its own, as each socket the reach opens has. `retire` does to the latest
 * what the reach does to a socket it gives up: everything asked of it after
 * is refused at once (`notSent`). It runs `quarks`, and takes files by `attach`.
 */
export function theStudio(quarks: QuarkDescriptor[], attach?: AgentBridge["attach"]) {
  const calls: unknown[] = [];
  const conversation = matterConversation();
  const ready = viewOf({
    engines: {
      claude: INSTALLED,
      codex: INSTALLED,
      opencode: INSTALLED,
      pi: INSTALLED,
      antigravity: INSTALLED,
    },
    session: sessionOn("claude"),
  });
  conversation.view(ready);
  conversation.entries([{ kind: "start", id: "start", at: 1, turn: "t", engine: "claude" }]);
  conversation.entries([
    { kind: "agent", id: "reply", at: 2, turn: "t", engine: "claude", text: "The plan is ready" },
  ]);
  let waiting: QuarkAgentWaiting[] = [];
  const toWaiting = new Set<(waiting: QuarkAgentWaiting[]) => void>();
  let snapshots = 0;
  let retired: (() => void) | undefined;
  const state: MatterState = {
    quarks,
    permissions: { installations: {}, seeWindows: true },
    hostStatus: "ready",
  };
  const connection = (): Connection => {
    let gone = false;
    retired = () => {
      gone = true;
    };
    const away = () => Promise.reject(notSent(STUDIO));
    const matter: DesktopBridge = desktopBridge({
      computer: STUDIO,
      state: () => (gone ? away() : Promise.resolve(state)),
      subscribe: () => () => {},
      call: async (_quark, call) => {
        if (gone) return away();
        calls.push(call.member);
        return { ok: true, value: null };
      },
    });
    const agent: AgentBridge = agentBridge({
      view: () => (gone ? away() : Promise.resolve(ready)),
      conversation: {
        ...conversation.group,
        snapshot: (target) => {
          if (gone) return away();
          snapshots += 1;
          return conversation.group.snapshot(target);
        },
        request: (to, request) => (gone ? away() : conversation.group.request(to, request)),
      },
      quarkAgents: {
        snapshot: () => (gone ? away() : Promise.resolve(waiting)),
        // A socket given up hears nothing more.
        subscribe(next) {
          const heard = (now: QuarkAgentWaiting[]) => {
            if (!gone) next(now);
          };
          toWaiting.add(heard);
          return () => toWaiting.delete(heard);
        },
      },
      ...(attach ? { attach: async (source) => (gone ? away() : attach(source)) } : {}),
      act: async () => (gone ? away() : { ok: true }),
      schedules: { ...noSchedules, snapshot: async () => ({ schedules: [] }) },
    });
    return {
      computer: STUDIO,
      matter,
      agent,
      base: `/computers/${STUDIO.id}`,
      state: { kind: "live" },
    };
  };
  return {
    calls,
    conversation,
    connection,
    snapshots: () => snapshots,
    retire: () => retired?.(),
    asks: (next: QuarkAgentWaiting[]) =>
      act(async () => {
        waiting = next;
        for (const listener of toWaiting) listener(next);
      }),
  };
}
export type Studio = ReturnType<typeof theStudio>;

/** The page's registry, to tell it what the reach would. */
export let registry: AtomRegistry.AtomRegistry | undefined;
function Held() {
  registry = useContext(RegistryContext);
  return null;
}

/** The Mac's roster of other computers, the Studio on it, which the test changes. */
export function macRoster() {
  let listed: ComputersView = {
    ok: true,
    computers: [{ ...STUDIO, origin: "https://studio.example.ts.net:4000" }],
  };
  const listeners = new Set<(view: ComputersView) => void>();
  return {
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => listed,
      onChange: (listener: (view: ComputersView) => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      // The Studio is reached only as the test says.
      ticket: () => new Promise<never>(() => {}),
    },
    /** The Studio removed here, by another way than this page's Settings. */
    removed: () =>
      act(async () => {
        listed = { ok: true, computers: [] };
        for (const listener of listeners) listener(listed);
      }),
  };
}

/** `windows` and Matter's conversation, which is on the Studio. */
export function withConversation(windows: Parameters<typeof started>[0] = []): WindowArea {
  const area = opened(started(windows), "conversation");
  return { ...area, computers: { ...area.computers, conversation: STUDIO.id } };
}

/** Enough turns for what a press or a new connection starts: a file kept, uploaded, then sent. */
export const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await act(async () => {});
};

/** The Mac's own window holding the Studio over `studio`'s first connection. */
export async function drawStudio(
  studio: Studio,
  area: WindowArea,
  roster = macRoster(),
  loadQuark?: () => Promise<QuarkUiModule>,
) {
  const mac = desktopBridge({
    computer: { id: HERE, name: "mac", icon: "desktop" },
    computers: roster.computers,
  });
  const macAgent = agentBridge();
  const device = deviceOf(mac, macAgent);
  await act(async () =>
    root.render(
      <ShellAtoms
        device={device}
        held={connections(ownConnection(mac, macAgent), [studio.connection()])}
        starting={[[windowAreaAtom, area]]}
      >
        <Held />
        <MatterWorkspace device={device} {...(loadQuark ? { loadQuark } : {})} />
      </ShellAtoms>,
    ),
  );
  await settle();
}

/** What the reach tells the page as the Studio's socket is given up. */
export const goneAway = async (studio: Studio) => {
  studio.retire();
  await act(async () => {
    registry?.set(factsAtom, {
      [STUDIO.id]: {
        reach: { kind: "unreachable" },
        trying: false,
        asked: false,
        tryNow: () => {},
      },
    });
    registry?.update(connectionsAtom, ({ here, all }) =>
      connections(
        here,
        all
          .filter((each) => each !== here)
          .map((each): Connection => ({ ...each, state: { kind: "away" } })),
      ),
    );
  });
  await settle();
};

/** What the reach tells the page as the Studio is back, over a new connection. */
export const backAgain = async (studio: Studio) => {
  await act(async () => {
    registry?.set(factsAtom, { [STUDIO.id]: { reach: { kind: "connected" } } });
    registry?.update(connectionsAtom, ({ here }) => connections(here, [studio.connection()]));
  });
  await settle();
};
