// @vitest-environment jsdom
// Settings at one of two computers a phone reaches: no page, sheet or form
// changes computer under the person. Each write reaches the computer it was
// made for, or nobody: never the other.
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, type ReactNode, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentBridge } from "../src/agent/bridge.ts";
import { backgroundCatalogue } from "../src/renderer/backgrounds.tsx";
import { type Connection, connections } from "../src/renderer/connections.ts";
import { publishedEntries } from "../src/renderer/palette/published.ts";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import type { SettingsTarget } from "../src/renderer/SettingsView.tsx";
import { SettingsWindow } from "../src/renderer/SettingsWindow.tsx";
import { ConnectionContext } from "../src/renderer/shell/connection.tsx";
import { everyQuarkAtom } from "../src/renderer/shell/matter-state.ts";
import { connectionsAtom, ShellAtoms } from "../src/renderer/shell/registry.tsx";
import {
  type OpensOn,
  openSettingsAtom,
  settingsChosenAtom,
  settingsTargetAtom,
} from "../src/renderer/shell/settings.ts";
import { DEFAULT_APPEARANCE } from "../src/sdk/appearance.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { ShownConversation } from "../src/sdk/desktop.ts";
import type { Person } from "../src/sdk/person.ts";
import type { AgentPreferences } from "../src/sdk/preferences.ts";
import type { ScheduleDraft, ScheduleView } from "../src/sdk/schedules.ts";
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
function computer(
  reached: typeof STUDIO,
  person: string,
  agents: AgentPreferences = {},
  schedules: ScheduleView[] = [],
) {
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
      snapshot: async () => ({ schedules }),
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
/** What Settings asked of the page: Matter's conversation, and a conversation shown. */
let pageAsked: {
  matter: [OpensOn, string | undefined][];
  shown: [ShownConversation, string][];
};
beforeEach(() => {
  localStorage.clear();
  pageAsked = { matter: [], shown: [] };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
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
async function settingsAtStudio(
  target: SettingsTarget,
  agents: AgentPreferences = {},
  schedules: ScheduleView[] = [],
) {
  const studio = computer(STUDIO, "Ada", agents, schedules);
  const mini = computer(MINI, "Grace", agents, schedules);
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
          askMatter={(on, draft) => pageAsked.matter.push([on, draft])}
          updating={{ applying: false, download: () => {} }}
          showConversation={(conversation, on) => pageAsked.shown.push([conversation, on])}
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
/** The page shown, held while its computer is away, and the status badge in its head. */
const held = () =>
  container.querySelector<HTMLFieldSetElement>("fieldset.settings-content")?.disabled;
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

test("Studio asleep keeps Settings at Studio until Mini is chosen, and Studio coming back doesn't take it again", async () => {
  const { mini } = await settingsAtStudio({ page: "you" });
  await studioSleeps(mini);
  expect(container.textContent).toContain("Connecting to studio");
  expect(nameField()).toBeNull();
  await choose("studio", "mini");
  expect(nameField()?.value).toBe("Grace");
  const studio = computer(STUDIO, "Ada");
  await act(async () =>
    registry.set(connectionsAtom, connections(null, [mini.connection, studio.connection])),
  );
  expect(nameField()?.value).toBe("Grace");
  expect(container.querySelector('[aria-label="Computer: mini"]')).not.toBeNull();
});

test("Settings at Studio: a schedule's conversation opens on Studio, and Ask Matter on its Quarks page asks Studio's, never Mini's, which holds the same quark", async () => {
  const record = "a".repeat(32);
  const schedules: ScheduleView[] = [
    {
      id: "0b6f2a4e-8f7b-4c1e-9d2a-3e5f6a7b8c9d",
      conversation: { kind: "matter" },
      text: "Plan my day",
      repeat: { kind: "hours", every: 3 },
      on: false,
    },
    {
      id: "1c7f3b5f-9f8c-4d2f-8e3b-4f6a7b8c9d0e",
      conversation: { kind: "quark", installation: "board-studio", key: "helper", record },
      text: "Tidy the board",
      repeat: { kind: "hours", every: 3 },
      on: false,
    },
  ];
  await settingsAtStudio({ page: "schedules" }, {}, schedules);
  await act(async () => {});
  await act(async () =>
    container.querySelector<HTMLElement>('button[aria-label="Open Matter"]')?.click(),
  );
  await act(async () =>
    container.querySelector<HTMLElement>('button[aria-label="Open Board of studio"]')?.click(),
  );
  expect(pageAsked.shown).toEqual([
    [{ kind: "matter" }, STUDIO.id],
    [{ kind: "quark", installation: "board-studio", key: "helper" }, STUDIO.id],
  ]);
  await act(async () => registry.set(settingsTargetAtom, { page: "quarks" }));
  await act(async () =>
    container
      .querySelector<HTMLElement>('button[aria-label="Ask Matter to make a quark"]')
      ?.click(),
  );
  expect(pageAsked.matter.map(([on]) => on)).toEqual([{ computer: STUDIO.id }]);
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

test("Settings opened at Studio while it is away, by its chooser or a search's Settings, holds Studio's page under the away line; Mini's and the device's pages stay live", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { studio, mini } = await settingsAtStudio({ page: "you" });
    await choose("studio", "mini");
    await studioAway(studio, mini);
    // At Mini, nothing is held and no line shows.
    await twoSeconds();
    expect([held(), awayLine()]).toEqual([false, undefined]);
    // By the chooser.
    await choose("mini", "studio");
    expect(held()).toBe(true);
    expect(awayLine()).toBeUndefined();
    await twoSeconds();
    expect(awayLine()).toBe("Connecting");
    expect(nameField()?.matches(":disabled")).toBe(true);
    // The device's pages are the device's: live, with no line.
    await press("Appearance");
    expect(container.querySelector("fieldset.settings-content")).toBeNull();
    expect(awayLine()).toBeUndefined();
    // By a search's Settings for Studio's quark, from Mini.
    await choose("studio", "mini");
    const [entry] = publishedEntries(
      [
        {
          quark: "board",
          installation: "board-studio",
          revision: "r1",
          generation: 1,
          entries: [
            { id: "today", title: "Today", kind: "Card", target: { kind: "place", view: "board" } },
          ],
        },
      ],
      [{ ...board("studio"), status: "failed" }],
      { computer: STUDIO.id, name: "studio" },
    );
    const target = entry?.actions[0]?.target;
    if (target?.kind !== "settings") throw new Error("No Settings action");
    await act(async () => registry.set(openSettingsAtom, { target: target.target, on: target.on }));
    await twoSeconds();
    expect(container.textContent).toContain("Board of studio");
    expect([held(), awayLine()]).toEqual([true, "Connecting to studio"]);
  } finally {
    vi.useRealTimers();
  }
});

test("Studio going away while its page shows holds the page under the away line; back, the line goes and a name typed there reaches Studio", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { studio, mini } = await settingsAtStudio({ page: "you" });
    expect(held()).toBe(false);
    await studioAway(studio, mini);
    expect(held()).toBe(true);
    await twoSeconds();
    expect(awayLine()).toBe("Connecting");
    await studioBack(studio, mini);
    // Its line, just shown, stays its minimum, then goes.
    expect(held()).toBe(false);
    await act(async () => void vi.advanceTimersByTime(WAIT_HELD_MS));
    expect(awayLine()).toBeUndefined();
    const typed = nameField();
    if (!typed) throw new Error("No name field");
    await type(typed, "Ada");
    await act(async () => typed.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    await act(async () => typed.blur());
    expect(studio.asked.person.map((person) => person.name)).toContain("Ada");
    expect(mini.asked.person).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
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
