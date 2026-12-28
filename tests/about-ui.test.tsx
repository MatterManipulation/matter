// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { QuarkAgentActivity } from "../src/agent/bridge.ts";
import {
  type AboutCommands,
  type AboutLicences,
  MATTER_BUG_URL,
  MATTER_PHONE_APPS_URL,
  MATTER_PRIVACY_DOC_URL,
  MATTER_REPO_URL,
  MATTER_SECURITY_URL,
} from "../src/contract/about.ts";
import { PRIVACY_CONNECTIONS } from "../src/contract/privacy.ts";
import type { AboutBridge, UpdatesBridge } from "../src/renderer/bridges.ts";
import { ownConnection } from "../src/renderer/connections.ts";
import { matterEntries } from "../src/renderer/palette/entries.ts";
import { scoreEntries, sectionsOf } from "../src/renderer/palette/rank.ts";
import { AboutSettings } from "../src/renderer/settings/AboutSettings.tsx";
import { searchSettings } from "../src/renderer/settings/catalog.ts";
import { GeneralSettings } from "../src/renderer/settings/GeneralSettings.tsx";
import {
  PageOwnerContext,
  SettingsPane,
  SettingsStateContext,
} from "../src/renderer/settings/Setting.tsx";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { SHOWN_NOW } from "../src/renderer/shell/settings.ts";
import { RESTART_BACK_MS, useRestartThere } from "../src/renderer/Updates.tsx";
import { DEFAULT_APPEARANCE } from "../src/sdk/appearance.ts";
import { IPC_FAILURE } from "../src/sdk/ipc-failure.ts";
import type { UpdatesView } from "../src/sdk/updates.ts";
import { ComputerAwayContext } from "../src/ui/host.tsx";
import { agentBridge, desktopBridge } from "./bridge-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  toast.dismiss();
});

const DEFAULT_COMMANDS: AboutCommands = {
  binDir: "/home/user/.matter/bin",
  platform: "linux",
  commands: [
    { name: "matter", status: "onPath", path: "/home/user/.matter/bin/matter" },
    { name: "matter-quark", status: "onPath", path: "/home/user/.matter/bin/matter-quark" },
  ],
};

const LONG_LICENCE_TEXT = Array.from(
  { length: 40 },
  (_, i) => `Line ${i + 1}: MIT License text`,
).join("\n");

const DEFAULT_LICENCES: AboutLicences = {
  matterLicence: "MIT License\n\nCopyright (c) Matter",
  packages: [
    {
      id: "effect@4.0.0",
      name: "effect",
      version: "4.0.0",
      licence: "MIT",
      source: "https://github.com/Effect-TS/effect",
    },
    {
      id: "dompurify@3.4.17",
      name: "dompurify",
      version: "3.4.17",
      licence: "Apache-2.0",
    },
  ],
};

function makeAboutBridge(overrides: Partial<AboutBridge> = {}): AboutBridge {
  return {
    commands: vi.fn(async () => DEFAULT_COMMANDS),
    licences: vi.fn(async () => DEFAULT_LICENCES),
    licenceText: vi.fn(async (id) =>
      id === "dompurify@3.4.17" ? LONG_LICENCE_TEXT : `Full licence text for ${id}`,
    ),
    ...overrides,
  };
}

const text = () => container.textContent ?? "";
const buttonByLabel = (label: string) =>
  [...container.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label,
  ) ?? null;

async function click(element: Element | null) {
  if (!(element instanceof HTMLElement)) throw new Error("Button not found");
  await act(async () => {
    element.click();
  });
}

async function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function renderAbout(overrides: Partial<Parameters<typeof AboutSettings>[0]> = {}) {
  const openExternal = vi.fn();
  const onCheck = vi.fn(async () => {});
  const onDownload = vi.fn();
  const onApply = vi.fn();
  const onAsk = vi.fn();
  const about = makeAboutBridge();
  await act(async () => {
    root.render(
      <AboutSettings
        updates={{ version: "2026.11.30.1", status: { kind: "upToDate" } }}
        applying={false}
        onApply={onApply}
        onDownload={onDownload}
        onCheck={onCheck}
        about={about}
        inApp={true}
        own={true}
        openExternal={openExternal}
        onAsk={onAsk}
        {...overrides}
      />,
    );
  });
  return { openExternal, onCheck, onDownload, onApply, onAsk, about };
}

/** Settings → About for studio on a page that isn't its own window, as
 * Settings wires it: its Restart asks first, then asks studio. `away` is
 * whether the page's connection to studio is away. */
function AboutThere({
  view,
  updates,
  away = false,
}: {
  view: UpdatesView;
  updates: UpdatesBridge;
  away?: boolean;
}) {
  const there = useRestartThere({ computer: STUDIO, away, view, updates });
  return (
    <ComputerAwayContext.Provider value={away}>
      <AboutSettings
        updates={view}
        applying={there.restarting}
        {...(there.restart ? { onApply: there.restart } : {})}
        onDownload={() => {}}
        onCheck={async () => {}}
        about={makeAboutBridge()}
        inApp={false}
        own={false}
        computerName="studio"
        openExternal={() => {}}
      />
      {there.modal}
    </ComputerAwayContext.Provider>
  );
}

const STUDIO = { id: "studio-id", name: "studio" };

/** One of studio's quarks' agents, at work. */
const working = (key: string): QuarkAgentActivity => ({
  owner: { kind: "quark", installation: "installation-code", key, record: `${key}-one` },
  quark: { id: "code", title: "Code" },
  name: key,
  place: "Code",
  engine: "codex",
  activity: { state: "working", since: 1 },
});

/** What the person reads in each toast now shown. */
const toasts = () => toast.getToasts().map((each) => ("title" in each ? String(each.title) : ""));

/** studio, version `version`, with `NEXT` ready to restart into. */
const NEXT = "2026.12.10.15";
const readyThere: UpdatesView = {
  version: "2026.12.09.10",
  status: { kind: "upToDate" },
  ready: { version: NEXT, how: "restart" },
};

/** Restart, then yes in its question. */
async function restartThere() {
  await click(buttonByLabel("Restart"));
  await click(inDialog("Restart"));
}

/** The question open over the page, if one is. */
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const inDialog = (label: string) =>
  [...(dialog()?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent?.trim() === label,
  ) ?? null;

describe("Settings → About", () => {
  test("shows plain Alpha note, merged version/update row, phone apps on desktop, and quiet link rows", async () => {
    const { openExternal, onCheck } = await renderAbout();

    expect(text()).toContain("Alpha");
    expect(text()).toContain("Your conversations and settings are kept when Matter updates.");
    expect(text()).toContain(
      "The tools for building quarks may still change, and each change is written down.",
    );
    expect(text()).toContain("Version 2026.11.30.1");
    expect(text()).toContain("Up to date");
    // No duplicate "Matter 2026.11.30.1" under the "Matter" identity header
    expect(text()).not.toContain("Matter 2026.11.30.1");
    expect(text()).toContain("/home/user/.matter/bin/matter");
    expect(container.querySelectorAll('.about-command-status[data-status="onPath"]')).toHaveLength(
      2,
    );
    expect(text()).toContain("Works in your terminal");

    await click(buttonByLabel("Check for updates"));
    expect(onCheck).toHaveBeenCalledTimes(1);

    await click(buttonByLabel("Phone apps — Use Matter on iPhone or Android"));
    expect(openExternal).toHaveBeenCalledWith(MATTER_PHONE_APPS_URL);

    await click(buttonByLabel("Read the full list"));
    expect(openExternal).toHaveBeenCalledWith(MATTER_PRIVACY_DOC_URL);

    await click(buttonByLabel("Source code on GitHub"));
    expect(openExternal).toHaveBeenCalledWith(MATTER_REPO_URL);

    await click(buttonByLabel("Report a bug on GitHub"));
    expect(openExternal).toHaveBeenCalledWith(MATTER_BUG_URL);

    await click(buttonByLabel("Report a vulnerability privately on GitHub"));
    expect(openExternal).toHaveBeenCalledWith(MATTER_SECURITY_URL);
  });

  test("hides Phone apps row when not in desktop app (phone or paired browser)", async () => {
    await renderAbout({ inApp: false });
    expect(text()).toContain("/home/user/.matter/bin/matter");
    expect(buttonByLabel("Phone apps — Use Matter on iPhone or Android")).toBeNull();
  });

  test("renders ready update, checking, downloading, failed check, didntStart and feedStale states", async () => {
    const states: { updates: UpdatesView; expected: string }[] = [
      {
        updates: {
          version: "2026.11.30.1",
          status: { kind: "upToDate" },
          ready: { version: "2026.12.01.1", how: "restart" },
        },
        expected: "Matter 2026.12.01.1 is ready",
      },
      {
        updates: {
          version: "2026.11.30.1",
          status: { kind: "checking" },
        },
        expected: "Checking for updates…",
      },
      {
        updates: {
          version: "2026.11.30.1",
          status: { kind: "downloading", version: "2026.12.01.1", received: 50, size: 100 },
        },
        expected: "Downloading Matter 2026.12.01.1…",
      },
      {
        updates: {
          version: "2026.11.30.1",
          status: { kind: "failed", message: "Couldn't reach the update site" },
        },
        expected: "Couldn't reach the update site",
      },
      {
        updates: {
          version: "2026.11.30.1",
          status: { kind: "upToDate" },
          didntStart: "2026.12.01.1",
        },
        expected:
          "Matter 2026.12.01.1 didn't start, so you're on the previous version. Matter will try the next update.",
      },
      {
        updates: {
          version: "2026.11.30.1",
          status: { kind: "upToDate" },
          feedStale: true,
        },
        expected:
          "Matter hasn't been able to check for updates for a week. The newest Matter is on its download page.",
      },
    ];

    for (const { updates, expected } of states) {
      await renderAbout({ updates });
      expect(text()).toContain(expected);
    }
  });

  test("keeps focus on Restart when Check for updates finds a ready update", async () => {
    const checked = Promise.withResolvers<void>();
    const about = makeAboutBridge();
    const renderWith = (updates: UpdatesView) =>
      act(async () => {
        root.render(
          <AboutSettings
            updates={updates}
            applying={false}
            onApply={() => {}}
            onDownload={() => {}}
            onCheck={() => checked.promise}
            about={about}
            inApp={true}
            openExternal={() => {}}
          />,
        );
      });

    await renderWith({ version: "2026.11.30.1", status: { kind: "upToDate" } });
    const checkBtn = buttonByLabel("Check for updates");
    expect(checkBtn).not.toBeNull();
    checkBtn?.focus();
    await click(checkBtn);

    await renderWith({
      version: "2026.11.30.1",
      status: { kind: "upToDate" },
      ready: { version: "2026.12.01.1", how: "restart" },
    });
    await act(async () => {
      checked.resolve();
      await checked.promise;
    });

    const restartBtn = buttonByLabel("Restart");
    expect(restartBtn).not.toBeNull();
    expect(document.activeElement).toBe(restartBtn);
  });

  test("shows plain command states, computer-named heading, Ask Matter remedy and retry", async () => {
    const about = makeAboutBridge({
      commands: vi
        .fn()
        .mockRejectedValueOnce(new Error("shell failed"))
        .mockResolvedValueOnce({
          binDir: "/home/user/.matter/bin",
          platform: "linux",
          pathUnread: true,
          commands: [
            {
              name: "matter",
              status: "notOnPath",
              launcher: "/home/user/.matter/bin/matter",
            },
            {
              name: "matter-quark",
              status: "shadowed",
              path: "/usr/local/bin/matter-quark",
              launcher: "/home/user/.matter/bin/matter-quark",
            },
          ],
        }),
    });

    const { onAsk } = await renderAbout({ about, own: false, computerName: "Studio" });
    expect(text()).toContain("On Studio");
    expect(text()).toContain("shell failed");
    await click(buttonByLabel("Try again"));

    expect(text()).toContain("Your terminal doesn't find it");
    expect(text()).toContain("Another program answers to this name");
    expect(text()).toContain(
      "Matter couldn't read your login shell's settings, so it checked its own.",
    );

    const askBtn = buttonByLabel("Ask Matter to fix this in my terminal");
    expect(askBtn).not.toBeNull();
    await click(askBtn);
    expect(onAsk).toHaveBeenCalledTimes(1);
    expect(onAsk.mock.calls[0]?.[0]).toContain("/usr/local/bin/matter-quark");
  });

  test("discloses every host in PRIVACY_CONNECTIONS under 'What connects to where'", async () => {
    await renderAbout();
    const toggle = buttonByLabel("What connects to where");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(text()).not.toContain("huggingface.co");

    await click(toggle);
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    const hosts = PRIVACY_CONNECTIONS.flatMap(({ items }) =>
      items.flatMap((item) => item.hosts ?? []),
    );
    expect(hosts).not.toHaveLength(0);
    for (const host of hosts) expect(text()).toContain(host);
    expect(text()).not.toContain("spellcheck");
    expect(text()).toContain("Tailscale name public");
  });

  test("opens licence viewer with focus in search, clamps long licences with Show all, and restores focus on Escape", async () => {
    const { about } = await renderAbout();
    await click(buttonByLabel("Open-source licences"));

    expect(text()).toContain("2 packages");
    expect(about.licenceText).not.toHaveBeenCalled();

    // Focus moves into the search input automatically
    const search = container.querySelector<HTMLInputElement>('input[type="search"]');
    expect(search).not.toBeNull();
    expect(document.activeElement).toBe(search);
    if (!search) return;

    // Expand Matter's own licence (no duplicate "Matter" card title above it)
    const matterRow = [...container.querySelectorAll("button.about-licence-trigger")].find((b) =>
      b.textContent?.includes("Matter"),
    );
    await click(matterRow ?? null);
    expect(text()).toContain("Copyright (c) Matter");

    // Expand a long licence and verify Show all toggles clamping
    await click(buttonByLabel("dompurify 3.4.17, Apache-2.0"));
    expect(about.licenceText).toHaveBeenCalledWith("dompurify@3.4.17");
    const pre = container.querySelector('pre.about-licence-text[data-clamped="true"]');
    expect(pre).not.toBeNull();
    const showAll = buttonByLabel("Show all");
    expect(showAll).not.toBeNull();
    await click(showAll);
    expect(pre?.getAttribute("data-clamped")).toBeNull();
    expect(buttonByLabel("Show less")).not.toBeNull();

    // Search narrows the list
    await setInputValue(search, "effect");
    expect(text()).toContain("1 of 2");
    expect(buttonByLabel("dompurify 3.4.17, Apache-2.0")).toBeNull();

    // Empty search shows empty state
    await setInputValue(search, "does-not-exist");
    expect(text()).toContain("No packages match that search.");

    // Escape closes the viewer and restores focus to Open-source licences
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    const licencesBtn = buttonByLabel("Open-source licences");
    expect(licencesBtn).not.toBeNull();
    expect(document.activeElement).toBe(licencesBtn);
  });

  test("General no longer renders Version or Check for updates", async () => {
    await act(async () => {
      root.render(
        <SettingsStateContext.Provider
          value={{
            values: {
              view: undefined,
              agents: undefined,
              appearance: DEFAULT_APPEARANCE,
              dictationKey: "either",
              seeWindows: true,
              changeLook: true,
            },
            apply: () => {},
            found: undefined,
          }}
        >
          <GeneralSettings onSound={() => {}} />
        </SettingsStateContext.Provider>,
      );
    });
    expect(text()).not.toContain("Version");
    expect(buttonByLabel("Check for updates")).toBeNull();
  });

  test("while a computer is away, computer-owned parts are held and mark last-reached state while device links stay live", async () => {
    const about = makeAboutBridge();
    const openExternal = vi.fn();
    await act(async () => {
      root.render(
        <ComputerAwayContext.Provider value={true}>
          <PageOwnerContext.Provider value="mixed">
            <SettingsPane heading="About">
              <AboutSettings
                updates={{ version: "2026.11.30.1", status: { kind: "upToDate" } }}
                applying={false}
                onDownload={() => {}}
                onCheck={async () => {}}
                about={about}
                inApp={true}
                own={false}
                computerName="Studio"
                openExternal={openExternal}
              />
            </SettingsPane>
          </PageOwnerContext.Provider>
        </ComputerAwayContext.Provider>,
      );
    });
    expect(text()).toContain("Up to date · when last reached");
    const checkBtn = buttonByLabel("Check for updates") as HTMLButtonElement | null;
    expect(checkBtn?.closest<HTMLFieldSetElement>("fieldset.settings-held")?.disabled).toBe(true);
    expect(checkBtn?.matches(":disabled")).toBe(true);

    // Phone apps and Source code stay clickable while the computer is away
    const phoneBtn = buttonByLabel(
      "Phone apps — Use Matter on iPhone or Android",
    ) as HTMLButtonElement | null;
    expect(phoneBtn).not.toBeNull();
    expect(phoneBtn?.closest("fieldset")).toBeNull();
    await click(phoneBtn);
    expect(openExternal).toHaveBeenCalledWith(MATTER_PHONE_APPS_URL);
  });

  test("on a page that isn't the computer's window, a ready restart is asked first with the agents working there and taken only at yes, and an install stays the computer's", async () => {
    const restart = vi.fn(async (_version: string) => true);
    const updates = { restart } as unknown as UpdatesBridge;
    const ready = (how: "restart" | "install"): UpdatesView => ({
      version: "2026.12.09.10",
      status: { kind: "upToDate" },
      ready: { version: "2026.12.10.15", how },
    });
    // Three of studio's quarks' agents work there.
    const agent = agentBridge({
      quarkActivity: {
        snapshot: async () => ["fix", "docs", "tests"].map(working),
        subscribe: () => () => {},
      },
    });
    const studio = ownConnection(
      desktopBridge({ computer: { ...STUDIO, icon: "desktop" } }),
      agent,
    );
    const show = (view: UpdatesView) =>
      act(async () =>
        root.render(
          <ShellAtoms bridge={desktopBridge()} elsewhere={[studio]}>
            <AboutThere view={view} updates={updates} />
          </ShellAtoms>,
        ),
      );

    await show(ready("install"));
    expect(text()).toContain("Update from Matter on computer.");
    expect(buttonByLabel("Install")).toBeNull();

    await show(ready("restart"));
    expect(text()).not.toContain("Update from Matter");
    await click(buttonByLabel("Restart"));
    expect(dialog()?.textContent).toContain("Restart Matter on studio?");
    await vi.waitFor(() => expect(dialog()?.textContent).toContain("working on it now"));
    expect(dialog()?.textContent).toContain(
      "studio restarts into Matter 2026.12.10.15, and what runs there stops. 3\u00a0agents are working on it now.",
    );
    await click(inDialog("Cancel"));
    expect(dialog()).toBeNull();
    expect(restart).not.toHaveBeenCalled();

    await click(buttonByLabel("Restart"));
    await click(inDialog("Restart"));
    expect(restart).toHaveBeenCalledExactlyOnceWith("2026.12.10.15");
    expect(text()).toContain("Matter is restarting…");
    expect((buttonByLabel("Restart") as HTMLButtonElement).disabled).toBe(true);

    // Back on the new version, with nothing ready: nothing says it is restarting.
    await show({ version: "2026.12.10.15", status: { kind: "upToDate" } });
    expect(text()).toContain("Version 2026.12.10.15");
    expect(text()).not.toContain("restarting");
    // And the next update ready there is offered afresh.
    await show({
      version: "2026.12.10.15",
      status: { kind: "upToDate" },
      ready: { version: "2026.12.11.08", how: "restart" },
    });
    expect(text()).toContain("Matter 2026.12.11.08 is ready");
    expect((buttonByLabel("Restart") as HTMLButtonElement).disabled).toBe(false);
  });

  test("a restart studio refused says its words and gives the button back", async () => {
    const restart = vi.fn(async () =>
      Promise.reject({
        [IPC_FAILURE]: true,
        code: "UPDATE_NOT_READY",
        message: "No new Matter is ready yet",
      }),
    );
    const updates = { restart } as unknown as UpdatesBridge;
    await act(async () => root.render(<AboutThere view={readyThere} updates={updates} />));
    await click(buttonByLabel("Restart"));
    expect(dialog()?.textContent).toContain(
      "studio restarts into Matter 2026.12.10.15, and what runs there stops.",
    );
    expect(dialog()?.textContent).not.toContain("working on it now");
    await click(inDialog("Restart"));
    expect(restart).toHaveBeenCalledOnce();
    expect(text()).toContain("Matter 2026.12.10.15 is ready");
    expect(text()).not.toContain("restarting");
    expect((buttonByLabel("Restart") as HTMLButtonElement).disabled).toBe(false);
    expect(toasts()).toEqual(["No new Matter is ready yet"]);
  });

  test("a restart never sent, studio known away, says so and gives the button back", async () => {
    const updates = {
      restart: async () =>
        Promise.reject({
          [IPC_FAILURE]: true,
          code: "COMPUTER_AWAY",
          message: "studio isn't reachable.",
        }),
    } as unknown as UpdatesBridge;
    await act(async () => root.render(<AboutThere view={readyThere} updates={updates} />));
    await restartThere();
    expect(text()).toContain("Matter 2026.12.10.15 is ready");
    expect(toasts()).toEqual(["studio isn't reachable."]);
  });

  for (const [ending, failure] of [
    [
      "studio's socket going with it",
      {
        code: "COMPUTER_DIDNT_ANSWER",
        message: "studio didn't answer.",
        detail: { mayHaveRun: true },
      },
    ],
    ["the connection closing", { message: "Matter's connection closed" }],
  ] as const)
    test(`a restart sent whose answer ends with ${ending} reads as restarting, says nothing, and ends once studio is back`, async () => {
      let fail: (cause: unknown) => void = () => {};
      const updates = {
        restart: () => new Promise<boolean>((_, reject) => (fail = reject)),
      } as unknown as UpdatesBridge;
      const show = (view: UpdatesView, away: boolean) =>
        act(async () => root.render(<AboutThere view={view} updates={updates} away={away} />));
      await show(readyThere, false);
      await restartThere();
      expect(text()).toContain("Matter is restarting…");
      // studio quits: its page goes away, and the request ends unanswered.
      await show(readyThere, true);
      await act(async () => fail({ [IPC_FAILURE]: true, ...failure }));
      expect(text()).toContain("Matter is restarting…");
      expect(text()).not.toContain("when last reached");
      expect(toasts()).toEqual([]);
      // Back on the new version.
      await show({ version: NEXT, status: { kind: "upToDate" } }, false);
      expect(text()).toContain(`Version ${NEXT}`);
      expect(text()).toContain("Up to date");
      expect(text()).not.toContain("restarting");
      expect(toasts()).toEqual([]);
    });

  test("studio back with the same update still ready gives Restart back at once, with nothing said", async () => {
    const updates = {
      restart: () => new Promise<boolean>(() => {}),
    } as unknown as UpdatesBridge;
    const show = (away: boolean) =>
      act(async () => root.render(<AboutThere view={readyThere} updates={updates} away={away} />));
    await show(false);
    await restartThere();
    await show(true);
    expect(text()).toContain("Matter is restarting…");
    await show(false);
    expect(text()).toContain("Matter 2026.12.10.15 is ready");
    expect((buttonByLabel("Restart") as HTMLButtonElement).disabled).toBe(false);
    expect(toasts()).toEqual([]);
  });

  test("studio not back in time after a restart sent: the row is its last reached, and the page says it isn't reachable", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let fail: (cause: unknown) => void = () => {};
      const updates = {
        restart: () => new Promise<boolean>((_, reject) => (fail = reject)),
      } as unknown as UpdatesBridge;
      const show = (away: boolean) =>
        act(async () =>
          root.render(<AboutThere view={readyThere} updates={updates} away={away} />),
        );
      await show(false);
      await restartThere();
      await show(true);
      await act(async () =>
        fail({
          [IPC_FAILURE]: true,
          code: "COMPUTER_DIDNT_ANSWER",
          message: "studio didn't answer.",
        }),
      );
      await act(async () => vi.advanceTimersByTime(RESTART_BACK_MS - 1));
      expect(text()).toContain("Matter is restarting…");
      expect(toasts()).toEqual([]);
      await act(async () => vi.advanceTimersByTime(1));
      expect(text()).toContain("Matter 2026.12.10.15 is ready · when last reached");
      expect(text()).not.toContain("restarting");
      expect(toasts()).toEqual(["studio isn't reachable."]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a restart that took, studio back on the new version, says nothing when its time is up", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const updates = {
        restart: async () => true,
      } as unknown as UpdatesBridge;
      const show = (view: UpdatesView, away: boolean) =>
        act(async () => root.render(<AboutThere view={view} updates={updates} away={away} />));
      await show(readyThere, false);
      await restartThere();
      await show({ version: NEXT, status: { kind: "upToDate" } }, false);
      // Away later for another reason: no restart of the person's is waited for.
      await show({ version: NEXT, status: { kind: "upToDate" } }, true);
      await act(async () => vi.advanceTimersByTime(RESTART_BACK_MS));
      expect(toasts()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a restart studio holds back while something installs there says so and gives the button back", async () => {
    const updates = { restart: async () => false } as unknown as UpdatesBridge;
    await act(async () => root.render(<AboutThere view={readyThere} updates={updates} />));
    await restartThere();
    expect(text()).toContain("Matter 2026.12.10.15 is ready");
    expect((buttonByLabel("Restart") as HTMLButtonElement).disabled).toBe(false);
    expect(toasts()).toEqual([
      "An agent program or a quark is installing. Try again when it finishes.",
    ]);
  });

  test("Settings search and palette rank Version and updates (About) first for 'update' and 'version'", () => {
    expect(searchSettings("update", true)[0]).toMatchObject({
      kind: "setting",
      setting: { id: "version", page: "about" },
    });
    expect(searchSettings("version", true)[0]).toMatchObject({
      kind: "setting",
      setting: { id: "version", page: "about" },
    });

    const entries = matterEntries([], false, true, SHOWN_NOW);
    for (const query of ["update", "version"]) {
      const scored = scoreEntries(entries, query, { uses: new Map(), now: 0 });
      const top = sectionsOf(scored)[0]?.rows[0];
      expect(top?.entry.id, `palette top match for "${query}"`).toBe("setting:version");
    }
  });
});
