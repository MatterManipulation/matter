// @vitest-environment jsdom
// Settings at one of two computers a phone reaches: no page, sheet or form
// changes computer under the person. Each write reaches the computer it was
// made for, or nobody: never the other.
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, type ReactNode, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentBridge } from "../src/agent/bridge.ts";
import { backgroundCatalogue } from "../src/renderer/backgrounds.tsx";
import { type Connection, connections } from "../src/renderer/connections.ts";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import type { SettingsTarget } from "../src/renderer/SettingsView.tsx";
import { SettingsWindow } from "../src/renderer/SettingsWindow.tsx";
import { ConnectionContext } from "../src/renderer/shell/connection.tsx";
import { everyQuarkAtom } from "../src/renderer/shell/matter-state.ts";
import { connectionsAtom, ShellAtoms } from "../src/renderer/shell/registry.tsx";
import {
  openSettingsAtom,
  settingsChosenAtom,
  settingsTargetAtom,
} from "../src/renderer/shell/settings.ts";
import { DEFAULT_APPEARANCE } from "../src/sdk/appearance.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { Person } from "../src/sdk/person.ts";
import type { AgentPreferences } from "../src/sdk/preferences.ts";
import type { ScheduleDraft } from "../src/sdk/schedules.ts";
import { ComputerAwayContext } from "../src/ui/conversation/away.ts";
import { type ConversationHost, ConversationHostContext } from "../src/ui/conversation/host.ts";
import { WAIT_HELD_MS } from "../src/ui/shown-wait.ts";
import { desktopBridge, noBranching, noCopyBack, noTakeBack } from "./bridge-fixture.ts";
import { answering, computerNamed, pageStorage, scriptedPhone } from "./phone-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STUDIO = computerNamed("studio", 1);
const MINI = computerNamed("mini", 2);

/** A board on a computer: the same quark ID on both, each its own installation. */
const board = (computer: string): QuarkDescriptor => ({
  manifest: {
    id: "board",
    title: `Board of ${computer}`,
    version: "1.0.0",
    kit: "2026.11.30.05",
    icon: "icon.svg",
    description: "A board.",
    renderer: "ui.js",
    window: { width: 600, height: 400 },
    operations: [],
  },
  installation: `board-${computer}`,
  revision: "r1",
  enabled: true,
  status: "ready",
  run: "none",
  source: { kind: "folder", path: "/quarks/board" },
});

/** A computer the phone holds, and everything asked of it. */
function computer(reached: typeof STUDIO, person: string, agents: AgentPreferences = {}) {
  const asked = {
    person: [] as Person[],
    agents: [] as AgentPreferences[],
    restored: 0,
    schedules: [] as ScheduleDraft[],
  };
  const matter = desktopBridge({
    computer: { id: reached.id, name: reached.name, icon: "desktop" },
    state: async () => ({
      quarks: [board(reached.name)],
      permissions: { installations: {}, seeWindows: true },
      hostStatus: "ready",
    }),
    person: {
      snapshot: { name: person },
      save: async (next) => {
        asked.person.push(next);
        return next;
      },
    },
    agentPreferences: {
      snapshot: { ok: true, preferences: agents },
      save: async (next) => void asked.agents.push(next),
      restoreDefaults: async () => {
        asked.restored += 1;
        return { ok: true, preferences: {} };
      },
    },
  });
  const agent = {
    takeBack: noTakeBack,
    copyBack: noCopyBack,
    ...noBranching,
    schedules: {
      snapshot: async () => ({ schedules: [] }),
      subscribe: () => () => {},
      add: async (_owner: unknown, draft: ScheduleDraft) => {
        asked.schedules.push(draft);
        return { ok: true };
      },
      update: async () => ({ ok: true }),
      remove: async () => ({ ok: true }),
      runNow: async () => ({ ok: true }),
      continueAt: async () => ({ ok: true }),
    },
  } as unknown as AgentBridge;
  const connection: Connection = {
    computer: matter.computer,
    matter,
    agent,
    base: `/computers/${reached.id}`,
    state: { kind: "live" },
  };
  return { connection, asked };
}

let container: HTMLDivElement;
let root: Root;
let registry: AtomRegistry.AtomRegistry;
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  toast.dismiss();
  container.remove();
});

/** The page's registry, as the test drives it. */
function Registry() {
  registry = useContext(RegistryContext);
  return null;
}

/** A computer's parts drawn as Matter draws them (`ComputerScope`): its
 * connection, whether it is away, and its conversations' host carrying its agents. */
const scope = (connection: Connection, part: ReactNode) => (
  <ConnectionContext.Provider value={connection}>
    <ComputerAwayContext value={connection.state.kind === "away"}>
      <ConversationHostContext.Provider
        value={
          {
            connection: {
              agent: connection.agent,
              base: connection.base,
              confirmations: undefined,
            },
          } as ConversationHost
        }
      >
        {part}
      </ConversationHostContext.Provider>
    </ComputerAwayContext>
  </ConnectionContext.Provider>
);

/** Settings on a phone holding Studio and Mini, at Studio, on `target`. */
async function settingsAtStudio(target: SettingsTarget, agents: AgentPreferences = {}) {
  const studio = computer(STUDIO, "Ada", agents);
  const mini = computer(MINI, "Grace", agents);
  const phone = scriptedPhone([answering(STUDIO), answering(MINI)]);
  await act(async () =>
    root.render(
      <ShellAtoms
        device={phoneDevice(phone.bridge, pageStorage())}
        held={connections(null, [studio.connection, mini.connection])}
      >
        <Registry />
        <SettingsWindow
          scope={scope}
          shown
          appearance={DEFAULT_APPEARANCE}
          changeAppearance={() => {}}
          previewAppearance={() => {}}
          backgrounds={backgroundCatalogue([], {}, new Map(), () => {})}
          askToFix={() => {}}
          askMatter={() => {}}
          updating={{ applying: false, download: () => {} }}
          showConversation={() => {}}
        />
      </ShellAtoms>,
    ),
  );
  await act(async () => {
    // As the page does: every computer's state is read while it is held.
    registry.mount(everyQuarkAtom);
    registry.set(settingsChosenAtom, STUDIO.id);
    registry.set(settingsTargetAtom, target);
  });
  await act(async () => {});
  return { studio, mini };
}

/** Studio goes away: the phone keeps its connection, away, as its reach does
 * (K1); and back, over a connection that answers. */
const studioAway = (studio: { connection: Connection }, mini: { connection: Connection }) =>
  act(async () =>
    registry.set(
      connectionsAtom,
      connections(null, [{ ...studio.connection, state: { kind: "away" } }, mini.connection]),
    ),
  );
const studioBack = (studio: { connection: Connection }, mini: { connection: Connection }) =>
  act(async () =>
    registry.set(connectionsAtom, connections(null, [studio.connection, mini.connection])),
  );
const awayLine = () =>
  container.querySelector(".settings-head [data-away-status]:not([data-leaving])")?.textContent;
/** Past the two seconds a drop must last before its line shows. */
const twoSeconds = () => act(async () => void vi.advanceTimersByTime(2_000));

/** Studio goes to sleep: the phone holds Mini alone, Studio still on its roster. */
const studioSleeps = (mini: { connection: Connection }) =>
  act(async () => registry.set(connectionsAtom, connections(null, [mini.connection])));

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((each) => each.textContent?.trim() === name);
const press = (name: string) =>
  act(async () => {
    const found = button(name);
    if (!found) throw new Error(`No button ${name}: ${document.body.textContent}`);
    found.click();
  });
const type = (field: HTMLInputElement | HTMLTextAreaElement, text: string) =>
  act(async () => {
    const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, "value")?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
const nameField = () =>
  container.querySelector<HTMLInputElement>('input[autocomplete="given-name"]');
/** Picks `name` in the computers' menu after the page's title. */
const choose = async (from: string, name: string) => {
  await act(async () =>
    container.querySelector<HTMLElement>(`[aria-label="Computer: ${from}"]`)?.click(),
  );
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
      .find((each) => each.textContent?.startsWith(name))
      ?.click(),
  );
};

test("a New schedule sheet opened on Studio goes with Studio as it sleeps: its draft is saved nowhere, never on Mini", async () => {
  const { studio, mini } = await settingsAtStudio({ page: "schedules" });
  await press("New schedule");
  const message = document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea');
  if (!message) throw new Error("No schedule sheet");
  await type(message, "Plan my day");
  await studioSleeps(mini);
  // Whatever is left to press is pressed: nothing reaches Mini.
  await act(async () =>
    document.querySelector<HTMLElement>('[role="dialog"] button[type="submit"]')?.click(),
  );
  expect(mini.asked.schedules).toEqual([]);
  expect(studio.asked.schedules).toEqual([]);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(container.textContent).toContain("Connecting to studio");
});

test("Restore defaults asked on Studio, confirmed once Studio sleeps, resets nothing of Mini's, which changed the same", async () => {
  const { mini } = await settingsAtStudio({ page: "general" }, { resume: false });
  await press("Restore defaults…");
  await studioSleeps(mini);
  await act(async () =>
    document.querySelector<HTMLElement>('[role="dialog"] .matter-confirm-action')?.click(),
  );
  expect(mini.asked.restored).toBe(0);
  expect(mini.asked.agents).toEqual([]);
});

test("Studio's quark page, Studio asleep, says where Studio stands: never Mini's quark of the same ID, nor that it was removed", async () => {
  const { mini } = await settingsAtStudio({ quark: "board" });
  expect(container.textContent).toContain("Board of studio");
  await studioSleeps(mini);
  expect(container.textContent).toContain("Connecting to studio");
  expect(container.textContent).not.toContain("Board of mini");
  expect(container.textContent).not.toContain("This quark was removed.");
});

test("a name typed on Studio's You, the computer then changed, is never written to Mini, which shows its own", async () => {
  const { studio, mini } = await settingsAtStudio({ page: "you" });
  const typed = nameField();
  if (!typed) throw new Error("No name field");
  await type(typed, "Ada");
  await choose("studio", "mini");
  expect(nameField()?.value).toBe("Grace");
  // Its field left on Mini, as a press elsewhere leaves it.
  await act(async () => nameField()?.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  await act(async () => nameField()?.blur());
  expect(mini.asked.person.map((person) => person.name)).not.toContain("Ada");
  expect(studio.asked.person.map((person) => person.name)).not.toContain("Grace");
});

test("Settings asked on Studio while it sleeps opens at Studio and says where it stands: nothing falls back to Mini", async () => {
  const { mini } = await settingsAtStudio({ page: "you" });
  await choose("studio", "mini");
  await studioSleeps(mini);
  expect(nameField()?.value).toBe("Grace");
  await act(async () =>
    registry.set(openSettingsAtom, { target: { quark: "board" }, on: { computer: STUDIO.id } }),
  );
  expect(container.textContent).toContain("Connecting to studio");
  expect(container.textContent).not.toContain("Board of mini");
});

test("Settings Connections on an away computer shows the away badge in its heading and holds Remote access and Pair a phone", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { studio, mini } = await settingsAtStudio({ page: "connections" });
    await act(async () => {});
    expect(awayLine()).toBeUndefined();
    const heldFieldsets = () => [
      ...container.querySelectorAll<HTMLFieldSetElement>("fieldset.settings-held"),
    ];
    expect(heldFieldsets().length).toBeGreaterThanOrEqual(2);
    expect(heldFieldsets().every((f) => !f.disabled)).toBe(true);

    await studioAway(studio, mini);
    await twoSeconds();
    expect(awayLine()).toBe("Connecting");
    expect(heldFieldsets().every((f) => f.disabled)).toBe(true);
    // Remote access toggle and Pair a phone live inside disabled fieldsets while away.
    const pairBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Pair a phone"),
    );
    expect(pairBtn?.matches(":disabled")).toBe(true);

    await studioBack(studio, mini);
    await act(async () => void vi.advanceTimersByTime(WAIT_HELD_MS));
    expect(awayLine()).toBeUndefined();
    expect(heldFieldsets().every((f) => !f.disabled)).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test("offline roster computers stay selectable in SettingsComputer and Settings stays visible while a computer's state loads", async () => {
  const { mini } = await settingsAtStudio({ page: "you" });
  await choose("studio", "mini");
  await studioSleeps(mini);
  // Switching to Mini while Studio is offline still keeps Studio in the switcher, marked Not connected.
  await act(async () =>
    container.querySelector<HTMLElement>('[aria-label="Computer: mini"]')?.click(),
  );
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].map((el) =>
    el.textContent?.trim(),
  );
  expect(items.some((text) => text?.includes("studio") && text?.includes("Not connected"))).toBe(
    true,
  );
  // Pending remote state never blanks the Settings window or device pages.
  const slowMatter = desktopBridge({
    computer: { id: STUDIO.id, name: STUDIO.name, icon: "desktop" },
    state: () => new Promise(() => {}),
  });
  const slowConn: Connection = {
    computer: slowMatter.computer,
    matter: slowMatter,
    agent: undefined,
    base: `/computers/${STUDIO.id}`,
    state: { kind: "live" },
  };
  await act(async () => {
    registry.set(connectionsAtom, connections(null, [slowConn, mini.connection]));
    registry.set(settingsChosenAtom, STUDIO.id);
    registry.set(settingsTargetAtom, { page: "appearance" });
  });
  expect(container.querySelector('[aria-label="Settings sections"]')).not.toBeNull();
  expect(container.textContent).toContain("Appearance");
});

const UNCONFIRMED_STUDIO =
  "studio didn't confirm, so whether it still lists this device in its Settings → Connections isn't known: look there.";

let run = 0;

/** Settings → Connections on a phone where Remove drops the computer from the
 * roster and connections at once, then waits for the test to deliver its answer. */
async function phoneConnectionsWithDelayedRemove(computers: readonly (typeof STUDIO)[]) {
  const mountKey = ++run;
  const held = computers.map((each) => computer(each, each.name));
  const phone = scriptedPhone(computers.map(answering));
  const pending: ((said: unknown) => void)[] = [];
  let remaining = computers.map(answering);
  let activeConnections = held.map((each) => each.connection);
  const device = phoneDevice(
    {
      ...phone.bridge,
      computers: {
        ...phone.bridge.computers,
        remove: (id) => {
          remaining = remaining.filter((each) => each.computer.id !== id);
          activeConnections = activeConnections.filter((each) => each.computer.id !== id);
          phone.change(remaining);
          registry.set(connectionsAtom, connections(null, activeConnections));
          return new Promise((resolve) => void pending.push(resolve));
        },
      },
    },
    pageStorage(),
  );
  const draw = (shown: boolean) =>
    act(async () =>
      root.render(
        <ShellAtoms key={mountKey} device={device} held={connections(null, activeConnections)}>
          <Registry />
          <SettingsWindow
            scope={scope}
            shown={shown}
            appearance={DEFAULT_APPEARANCE}
            changeAppearance={() => {}}
            previewAppearance={() => {}}
            backgrounds={backgroundCatalogue([], {}, new Map(), () => {})}
            askToFix={() => {}}
            askMatter={() => {}}
            updating={{ applying: false, download: () => {} }}
            showConversation={() => {}}
          />
        </ShellAtoms>,
      ),
    );
  await draw(true);
  await act(async () => {
    registry.mount(everyQuarkAtom);
    registry.set(settingsChosenAtom, computers[0]?.id ?? null);
    registry.set(settingsTargetAtom, { page: "connections" });
  });
  await act(async () => {});
  const removeStudio = async () => {
    await act(async () => {
      const more = container.querySelector<HTMLButtonElement>(
        'button[aria-label="More for studio"]',
      );
      if (!more) throw new Error(`No More for studio: ${container.textContent}`);
      more.click();
    });
    await act(async () => {
      const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (each) => each.textContent?.trim() === "Remove",
      );
      if (!item) throw new Error("No Remove menu item");
      item.click();
    });
    await act(async () => {
      const confirm = document.querySelector<HTMLElement>('[role="dialog"] .matter-confirm-action');
      if (!confirm) throw new Error("No Remove confirmation button");
      confirm.click();
    });
    await act(async () => {});
  };
  const answer = async (said: unknown) => {
    const resolve = pending.shift();
    if (!resolve) throw new Error("No pending Remove");
    await act(async () => {
      resolve(said);
      await Promise.resolve();
    });
  };
  return { draw, removeStudio, answer };
}

const shownToasts = () => toast.getToasts().map((shown) => ("title" in shown ? shown.title : ""));

test("a phone Remove whose roster change remounts Connections still shows unconfirmed words, and clears on the next act", async () => {
  const { removeStudio, answer } = await phoneConnectionsWithDelayedRemove([STUDIO, MINI]);
  await removeStudio();
  // Roster already dropped Studio and Settings switched to Mini before Remove answered.
  expect(container.textContent).toContain("Use Matter on mini");
  expect(container.textContent).not.toContain("Use Matter on studio");
  expect(container.textContent).not.toContain(UNCONFIRMED_STUDIO);

  await answer({ there: "unconfirmed" });
  expect(container.textContent).toContain(UNCONFIRMED_STUDIO);
  expect(shownToasts()).toEqual([]);

  // A new act on Connections clears Remove's notice.
  await press("Add a computer");
  expect(container.textContent).not.toContain(UNCONFIRMED_STUDIO);
});

test("removing a phone's last computer keeps Connections open and shows delayed unconfirmed words there", async () => {
  const { removeStudio, answer } = await phoneConnectionsWithDelayedRemove([STUDIO]);
  await removeStudio();
  expect(container.textContent).toContain("No computers yet.");

  await answer({ there: "unconfirmed" });
  expect(container.textContent).toContain(UNCONFIRMED_STUDIO);
  expect(shownToasts()).toEqual([]);
});

test("leaving Connections before a phone Remove answers unconfirmed raises one toast and shows nothing on return", async () => {
  const { removeStudio, answer } = await phoneConnectionsWithDelayedRemove([STUDIO, MINI]);
  await removeStudio();
  // Leave Connections for another Settings page before the answer arrives.
  await act(async () => registry.set(settingsTargetAtom, { page: "you" }));

  await answer({ there: "unconfirmed" });
  expect(shownToasts()).toEqual([UNCONFIRMED_STUDIO]);

  // Coming back to Connections does not show the words a second time.
  await act(async () => registry.set(settingsTargetAtom, { page: "connections" }));
  expect(container.textContent).not.toContain(UNCONFIRMED_STUDIO);
});

test("leaving Settings before a phone Remove answers unconfirmed raises one toast and shows nothing on return", async () => {
  const { draw, removeStudio, answer } = await phoneConnectionsWithDelayedRemove([STUDIO, MINI]);
  await removeStudio();
  await draw(false);

  await answer({ there: "unconfirmed" });
  expect(shownToasts()).toEqual([UNCONFIRMED_STUDIO]);

  await draw(true);
  expect(container.textContent).not.toContain(UNCONFIRMED_STUDIO);
});

test("phone Remove answering unpaired or already shows nothing on Connections or as a toast", async () => {
  for (const there of ["unpaired", "already"] as const) {
    // Staying on Connections across the remount.
    const stayed = await phoneConnectionsWithDelayedRemove([STUDIO, MINI]);
    await stayed.removeStudio();
    await stayed.answer({ there });
    expect(container.textContent).not.toContain("didn't confirm");
    expect(shownToasts()).toEqual([]);

    // Leaving Connections before the answer arrives.
    const left = await phoneConnectionsWithDelayedRemove([STUDIO, MINI]);
    await left.removeStudio();
    await act(async () => registry.set(settingsTargetAtom, { page: "you" }));
    await left.answer({ there });
    expect(shownToasts()).toEqual([]);
    await act(async () => registry.set(settingsTargetAtom, { page: "connections" }));
    expect(container.textContent).not.toContain("didn't confirm");
  }
});
