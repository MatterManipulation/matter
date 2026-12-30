// @vitest-environment jsdom
// Settings in the hand: its list says each page's value now, a search's
// results take the list's place, a thing's row opens its menu, and a page's
// one act is in the dock. A narrow window under a mouse keeps what it had.

import { RegistryContext } from "@effect/atom-react/RegistryContext";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, useContext } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { AgentBridge } from "../src/agent/bridge.ts";
import type { SkillsBridge } from "../src/contract/skills.ts";
import { backgroundCatalogue } from "../src/renderer/backgrounds.tsx";
import { type Connection, connections } from "../src/renderer/connections.ts";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import type { SettingsTarget } from "../src/renderer/SettingsView.tsx";
import { SettingsWindow } from "../src/renderer/SettingsWindow.tsx";
import { connectionsAtom, ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { settingsChosenAtom, settingsTargetAtom } from "../src/renderer/shell/settings.ts";
import { DEFAULT_APPEARANCE } from "../src/sdk/appearance.ts";
import type { InstalledQuarkSummary } from "../src/sdk/desktop.ts";
import type { ScheduleView } from "../src/sdk/schedules.ts";
import { INSTALLED, runningSession } from "./agent-store-fixture.tsx";
import { agentBridge, desktopBridge, heldAs } from "./bridge-fixture.ts";
import { HandFrame, handScope } from "./hand-frame.tsx";
import { buttonIn, press, typeInto } from "./page-controls.ts";
import { container, root, rootPerTest } from "./page-root.ts";
import { answering, computerNamed, pageStorage, scriptedPhone } from "./phone-fixture.ts";
import { quarkOf, stateOf, WITH_WINDOW } from "./window-fixture.ts";

const STUDIO = computerNamed("studio", 1);
const MINI = computerNamed("mini", 2);
const schedules: ScheduleView[] = [
  {
    id: "s1",
    text: "Look at new pull requests",
    repeat: { kind: "hours", every: 3 },
    on: true,
    conversation: { kind: "matter" },
    next: Date.now() + 3_600_000,
  },
  {
    id: "s2",
    text: "Weekly summary",
    repeat: { kind: "hours", every: 24 },
    on: false,
    conversation: { kind: "matter" },
  },
];

let registry: AtomRegistry.AtomRegistry;
const removed = vi.fn(async () => ({ ok: true as const }));
beforeEach(() => {
  localStorage.clear();
  removed.mockClear();
});
rootPerTest();

function Registry() {
  registry = useContext(RegistryContext);
  return null;
}

/** Settings on a phone holding Studio and Mini, at Studio, on `target`. */
async function settings(
  target: SettingsTarget,
  hand = true,
  yours: Awaited<ReturnType<SkillsBridge["yours"]>> = [],
  board: Partial<InstalledQuarkSummary> = {},
) {
  const held = [STUDIO, MINI].map(({ id, name }) =>
    heldAs(
      desktopBridge({
        computer: { id, name, icon: "desktop" },
        person: { snapshot: { name: "Alex" } },
        state: async () =>
          stateOf({
            ...quarkOf("board", { ...WITH_WINDOW, title: "Board" }),
            enabled: board.enabled ?? true,
          }),
        quarks: {
          ...desktopBridge().quarks,
          snapshot: async () => ({
            installed: [
              {
                id: "board",
                title: "Board",
                version: "1.0.0",
                summary: "A board.",
                installation: "board",
                source: { kind: "folder", path: "/quarks/board" },
                revision: "r1",
                enabled: true,
                dataFolder: "/data/board",
                ...board,
              },
            ],
            building: [],
            failed: [],
          }),
        },
        skills: {
          yours: async () => yours,
          quarks: async () => [
            {
              installation: "board",
              name: "board-notes",
              description: "Use when the person wants notes on a board.",
              fromMatter: true,
            },
          ],
          sync: async () => ({ ok: true, enabled: false, heldBack: [], unshared: [] }),
          onSync: () => () => {},
        },
        integrations: {
          list: async () => ({
            accountEmail: "alex@example.com",
            items: [
              {
                id: "gmail",
                name: "Gmail",
                description: "Search and draft mail, and read whole conversations.",
                state: "ready",
              },
              {
                id: "calendar",
                name: "Google Calendar",
                description: "See and plan your days.",
                state: "needs-auth",
              },
              { id: "drive", name: "Google Drive", description: "Read files.", state: "failed" },
            ],
          }),
          icon: async () => null,
          change: async () => {},
        },
        updates: {
          ...(desktopBridge() as unknown as { updates: object }).updates,
          snapshot: async () => ({ version: "2026.12.01.10", status: { kind: "upToDate" } }),
        },
      } as never),
      agentBridge({
        view: async () => ({
          engines: {
            claude: INSTALLED,
            codex: { ...INSTALLED, identity: { signedIn: false } },
            opencode: { ...INSTALLED, install: { state: "absent" } },
            pi: { ...INSTALLED, install: { state: "absent" } },
            antigravity: { ...INSTALLED, install: { state: "absent" } },
          },
          session: runningSession({ running: false }),
        }),
        schedules: {
          ...agentBridge().schedules,
          snapshot: async () => ({ schedules }),
          remove: removed,
        },
      } as Partial<AgentBridge>),
    ),
  );
  await act(async () =>
    root.render(
      <ShellAtoms
        device={phoneDevice(
          scriptedPhone([answering(STUDIO), answering(MINI)]).bridge,
          pageStorage(),
        )}
        held={connections(null, held)}
      >
        <Registry />
        <HandFrame hand={hand}>
          <SettingsWindow
            scope={handScope}
            shown
            appearance={DEFAULT_APPEARANCE}
            changeAppearance={() => {}}
            previewAppearance={() => {}}
            backgrounds={backgroundCatalogue([], {}, new Map(), () => {})}
            askToFix={() => {}}
            askMatter={() => {}}
            updating={{ check: () => {}, review: () => {}, download: () => {} }}
            showConversation={() => {}}
          />
        </HandFrame>
      </ShellAtoms>,
    ),
  );
  await act(async () => {
    registry.set(settingsChosenAtom, STUDIO.id);
    registry.set(settingsTargetAtom, target);
  });
  await act(async () => {});
}

const list = () => container.querySelector('nav[aria-label="Settings sections"]');
/** Each row of the list, its name and its value. */
const rows = () =>
  [...(list()?.querySelectorAll(".matter-hand-row") ?? [])].map((row) =>
    [".matter-hand-row-name", ".matter-hand-row-value"]
      .flatMap((part) => row.querySelector(part)?.textContent ?? [])
      .join(": "),
  );
const dock = (label: string) => container.querySelector(`section[aria-label="${label}"]`);
const menuItems = () =>
  [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((each) =>
    each.textContent?.trim(),
  );
const rowNamed = (name: string) =>
  [...container.querySelectorAll<HTMLElement>("button.matter-hand-row-press")].find(
    (row) => row.querySelector(".matter-hand-row-name")?.textContent === name,
  );

test("the list says each page's value where Matter knows it, in the hand's order", async () => {
  await settings({ page: "you" });
  expect(rows()).toEqual([
    "You: Alex",
    "Appearance: Tokyo Night",
    "Chat",
    "Connections: 2 computers",
    "General",
    "Providers: 1 ready",
    "Schedules: 1 on",
    "Allowed actions",
    "Skills",
    "Quarks: 1",
    "About: Up to date",
  ]);
  // Codex is here and signed out: its page needs the person.
  expect(list()?.querySelector('[aria-label="Sign in to Codex"]')).not.toBeNull();
});

test("a search's results take the list's place, each with its page, and a pick goes there", async () => {
  await settings({ page: "you" });
  const field = dock("Search settings")?.querySelector<HTMLInputElement>("input");
  if (!field) throw new Error("No search in the dock");
  await typeInto(field, "time format");
  expect(list()).toBeNull();
  const found = container.querySelector('ul[aria-label="Settings found"]');
  expect(found?.querySelector("li")?.textContent).toBe("Time formatGeneral");
  await press(found?.querySelector("button") ?? null);
  expect(registry.get(settingsTargetAtom)).toMatchObject({
    page: "general",
    setting: "timeFormat",
  });
  expect(list()).not.toBeNull();
  await typeInto(field, "zzzz");
  expect(container.textContent).toContain("No setting matches that.");
});

test("a computer's row opens its menu, Remove last, and Remove still asks", async () => {
  await settings({ page: "connections" });
  expect(container.querySelector('[aria-label^="More for"]')).toBeNull();
  await press(rowNamed("mini") ?? null);
  expect(menuItems()).toEqual(["Rename", "Change icon", "Remove"]);
  const remove = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].at(-1);
  expect(remove?.hasAttribute("data-danger")).toBe(true);
  await press(remove ?? null);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Remove mini?");
});

test("a schedule's row opens its menu with its conversation, and keeps its switch", async () => {
  await settings({ page: "schedules" });
  const row = rowNamed("Look at new pull requests");
  expect(row?.parentElement?.querySelector('[role="switch"]')).not.toBeNull();
  // Named for what it does, its press says its rule and next run too.
  const says = row?.getAttribute("aria-describedby")?.split(" ") ?? [];
  expect(says.map((id) => document.getElementById(id)?.textContent).join()).toContain("3 hours");
  await press(row ?? null);
  expect(menuItems()).toEqual(["Open Matter", "Edit", "Run now", "Delete"]);
});

test.each([
  ["connections", "Connections", "Add a computer or phone"],
  ["schedules", "Schedules", "New schedule"],
  ["skills", "Skills", "New skill"],
] as const)("%s has its one act in the dock and not on the page", async (page, label, act) => {
  await settings({ page });
  expect(buttonIn(dock(label) ?? document.createElement("i"), act)).toBeTruthy();
  const main = container.querySelector(".settings-pane");
  expect(main?.textContent).not.toContain(act);
  expect(main?.querySelector('.matter-button[data-variant="primary"]')).toBeNull();
});

test.each([
  ["schedules", "Schedules", "New schedule"],
  ["skills", "Skills", "New skill"],
] as const)(
  "the act of %s is off while its computer is away, and says so at a press",
  async (page, label, name) => {
    await settings({ page });
    const add = () => buttonIn(dock(label) ?? document.createElement("i"), name);
    expect(add()?.hasAttribute("aria-disabled")).toBe(false);
    const stand = (state: Connection["state"]) =>
      act(async () =>
        registry.set(
          connectionsAtom,
          connections(
            null,
            registry.get(connectionsAtom).all.map((each) => ({ ...each, state })),
          ),
        ),
      );
    await stand({ kind: "away" });
    expect(add()?.getAttribute("aria-disabled")).toBe("true");
    await press(add() ?? null);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(dock(label)?.querySelector('[role="status"]')?.textContent).toBe(
      "studio isn't connected.",
    );
    await stand({ kind: "live" });
    await press(add() ?? null);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  },
);

test("Add a computer or phone asks which of the two", async () => {
  await settings({ page: "connections" });
  await press(buttonIn(dock("Connections") as HTMLElement, "Add a computer or phone"));
  const sheet = document.querySelector('[role="dialog"]');
  expect(sheet?.textContent).toContain("Add a computer");
  expect(sheet?.textContent).toContain("Pair a phone");
});

test("Providers lists the agents, each a page of its own", async () => {
  await settings({ page: "agent" });
  expect(container.querySelector('.settings-pane [role="tablist"]')).toBeNull();
  await press(rowNamed("Claude") ?? null);
  expect(registry.get(settingsTargetAtom)).toEqual({ page: "agent", part: "claude" });
  expect(container.querySelector(".settings-pane h2")?.textContent).toBe("Claude");
});

test("a narrow window under a mouse keeps its sidebar, tabs, buttons and search", async () => {
  await settings({ page: "connections" }, false);
  expect(container.querySelector(".matter-hand-row")).toBeNull();
  expect(container.querySelector(".settings-rail")).not.toBeNull();
  expect(container.querySelector('[aria-label="More for mini"]')).not.toBeNull();
  expect(container.querySelector(".settings-pane")?.textContent).toContain("Add a computer");
  expect(dock("Search settings")?.querySelector('input[role="combobox"]')).not.toBeNull();
  await act(async () => registry.set(settingsTargetAtom, { page: "agent" }));
  expect(container.querySelector('.settings-pane [role="tablist"]')).not.toBeNull();
});

test("a schedule's failed change is said under its row, not inside its press", async () => {
  removed.mockRejectedValueOnce(new Error("Fixture: refused"));
  await settings({ page: "schedules" });
  await press(rowNamed("Look at new pull requests") ?? null);
  await press([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].at(-1) ?? null);
  const said = container.querySelector(".matter-hand-row [role=alert]");
  expect(said).not.toBeNull();
  expect(said?.closest("button")).toBeNull();
});

test("a quark's row is its name and switch, its description left to its page", async () => {
  await settings({ page: "quarks" });
  const row = rowNamed("Board");
  expect(row?.textContent).toBe("Board");
  expect(row?.parentElement?.querySelector('[role="switch"]')).not.toBeNull();
});

test("a quark that is off has its update on its page in the hand; at the desk its row has it", async () => {
  const waiting = { enabled: false, update: { commit: "c2" } } as const;
  await settings({ quark: "board" }, true, [], waiting);
  const pane = () => container.querySelector<HTMLElement>(".settings-pane");
  expect(pane()?.textContent).toContain("Board is off");
  expect(pane()?.textContent).toContain("Board has an update");
  expect(buttonIn(pane() as HTMLElement, "Update…")).toBeTruthy();
  await settings({ quark: "board" }, false, [], waiting);
  expect(pane()?.textContent).toContain("Board is off");
  expect(pane()?.textContent).not.toContain("has an update");
});

const skill = { revision: "r1", files: "/skills", linked: false, claudeHasOwn: false };
const reports = {
  ...skill,
  name: "weekly-report",
  state: "ready",
  description: "Use when the weekly report is due.",
  onlyHere: false,
} as const;
const broken = { ...skill, name: "torn-page", state: "unreadable", onlyHere: false } as const;

test("a skill's row is its name, with a line only for what is wrong", async () => {
  await settings({ page: "skills" }, true, [reports, broken]);
  expect(rowNamed("Weekly report")?.textContent).toBe("Weekly report");
  expect(rowNamed("Board notes")?.textContent).toBe("Board notes");
  expect(rowNamed("Building quarks")?.textContent).toBe("Building quarksGuide");
  expect(rowNamed("Torn page")?.textContent).toBe("Torn pageMatter can't read this skill.");
  expect(container.textContent).not.toContain("Instructions for one kind of work");
});

test("with no skill yet, Skills says what one is", async () => {
  await settings({ page: "skills" });
  expect(container.textContent).toContain("Instructions for one kind of work");
});

test("New skill asks who writes it, and is the page's only way to one", async () => {
  await settings({ page: "skills" }, true, [reports]);
  expect(container.textContent).not.toContain("Teach a skill");
  await press(buttonIn(dock("Skills") as HTMLElement, "New skill"));
  const sheet = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!sheet) throw new Error("No sheet");
  expect(
    [...sheet.querySelectorAll(".matter-hand-row-name")].map((each) => each.textContent),
  ).toEqual(["Ask an agent to write it", "Write it yourself"]);
  await press(sheet.querySelectorAll<HTMLElement>(".matter-hand-row-press")[1] ?? null);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("When to use");
});

test("an agent's page says where it stands in a row, with the program it runs", async () => {
  await settings({ page: "agent", part: "claude" });
  const row = container.querySelector(".settings-pane .matter-setting");
  expect(row?.querySelector(".matter-setting-name")?.textContent).toContain("Claude");
  expect(row?.querySelector(".matter-setting-control")?.textContent).toBe("Ready");
  expect(row?.querySelector(".settings-engine-program")?.textContent).toContain("/");
});

test("a connector's row is its name and state, and a press reads what it is", async () => {
  await settings({ page: "agent", part: "claude" });
  const row = rowNamed("Gmail");
  expect(row?.querySelector(".matter-hand-row-line")).toBeNull();
  expect(row?.parentElement?.textContent).toContain("Ready");
  await press(row ?? null);
  expect(rowNamed("Gmail")?.textContent).toContain("read whole conversations.");
  // The agent's own row says whose account, once.
  expect(container.querySelector(".settings-engine-line")?.textContent).toBe("alex@example.com");
  expect(container.textContent?.split("alex@example.com")).toHaveLength(2);
});

test("a connector with acts says what it is over them, in its menu", async () => {
  await settings({ page: "agent", part: "claude" });
  await press(rowNamed("Google Calendar") ?? null);
  expect(menuItems()).toEqual(["Sign in at claude.ai"]);
  expect(document.querySelector(".matter-sheet-detail")?.textContent).toBe(
    "See and plan your days.",
  );
});
