// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { AppearancePanel } from "../src/renderer/AppearancePanel.tsx";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { QuarkChange } from "../src/sdk/desktop.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { desktopBridge } from "./bridge-fixture.ts";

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
});

const menu = (label: string) =>
  container.querySelector<HTMLButtonElement>(`[aria-haspopup="listbox"][aria-label="${label}"]`);
const open = (label: string) =>
  act(async () => {
    menu(label)?.focus();
    menu(label)?.click();
  });
const press = (key: string) =>
  act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
/** Each option of the open menu, as its name and the line under it. */
const options = () =>
  [...container.querySelectorAll('[role="option"]')].map((option) => option.textContent);

const backgrounds: QuarkDescriptor = {
  manifest: {
    id: "backgrounds",
    title: "Backgrounds",
    version: "0.1.0",
    kit: "2026.11.30.05",
    icon: "icon.svg",
    description: "Skies to set behind your windows.",
    renderer: "ui.js",
    window: { width: 600, height: 400 },
    operations: [],
    backgrounds: [{ name: "space", title: "Space" }],
  },
  installation: "backgrounds",
  revision: "r1",
  enabled: true,
  status: "ready",
  run: "none",
  source: { kind: "matter" },
  rendererUrl: "app://matter/quarks/backgrounds/ui.js",
};

test("Appearance lists every installed theme or background provider, including disabled and failed ones", async () => {
  const themes: QuarkDescriptor = {
    ...backgrounds,
    manifest: {
      ...backgrounds.manifest,
      id: "deep-time",
      title: "Deep time",
      backgrounds: [],
      themes: ["dust-lane"],
    },
    source: { kind: "folder", path: "/quarks/deep-time" },
    enabled: false,
  };
  const failed: QuarkDescriptor = {
    ...backgrounds,
    manifest: { ...backgrounds.manifest, id: "sky", title: "Sky" },
    source: {
      kind: "git",
      url: "https://example.com/sky.git",
      ref: "main",
      commit: "a".repeat(40),
      tree: "b".repeat(40),
    },
    error: "The background couldn't start.",
  };
  const unrelated: QuarkDescriptor = {
    ...backgrounds,
    manifest: { ...backgrounds.manifest, id: "notes", title: "Notes", themes: [], backgrounds: [] },
  };
  const opened: string[] = [];
  const switched: [string, boolean][] = [];
  await act(async () =>
    root.render(
      <ShellAtoms bridge={desktopBridge()}>
        <AppearancePanel
          backgrounds={{ choices: [], of: () => ({ kind: "none" }), report: () => {} }}
          quarks={[backgrounds, unrelated, themes, failed]}
          onChange={() => {}}
          onPreview={() => {}}
          onReplay={() => {}}
          onOpenQuark={(id) => opened.push(id)}
          onQuarkEnabled={async (id, enabled) => {
            switched.push([id, enabled]);
            return { ok: true, quarks: { installed: [], building: [], failed: [] } };
          }}
        />
      </ShellAtoms>,
    ),
  );
  const toggles = [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')];
  expect(
    toggles.map((toggle) => [
      toggle.getAttribute("aria-label"),
      toggle.getAttribute("aria-checked"),
    ]),
  ).toEqual([
    ["Backgrounds", "true"],
    ["Deep time", "false"],
    ["Sky", "true"],
  ]);
  expect(container.textContent).toContain(failed.error);
  const open = container.querySelector<HTMLButtonElement>('button[aria-label="Open Deep time"]');
  expect(open).not.toBeNull();
  await act(async () => open?.click());
  await act(async () => toggles[1]?.click());
  expect(opened).toEqual(["deep-time"]);
  expect(switched).toEqual([["deep-time", true]]);
});

test("a quark's switch on the Appearance page keeps the focus while it turns, and takes no second press", async () => {
  const switched: [string, boolean][] = [];
  let turned = () => {};
  const snapshot = appearanceSnapshot();
  let push = (_: import("../src/sdk/appearance.ts").AppearanceSnapshot) => {};
  const bridge = desktopBridge({
    appearance: {
      ...desktopBridge().appearance,
      snapshot,
      onChange: (listener) => {
        push = listener;
        return () => {};
      },
    },
  });
  await act(async () =>
    root.render(
      <ShellAtoms bridge={bridge}>
        <AppearancePanel
          backgrounds={{ choices: [], of: () => ({ kind: "none" }), report: () => {} }}
          quarks={[backgrounds]}
          onChange={() => {}}
          onPreview={() => {}}
          onReplay={() => {}}
          onOpenQuark={() => {}}
          onQuarkEnabled={(id, enabled) => {
            switched.push([id, enabled]);
            return new Promise<QuarkChange>((resolve) => {
              turned = () =>
                resolve({ ok: true, quarks: { installed: [], building: [], failed: [] } });
            });
          }}
        />
      </ShellAtoms>,
    ),
  );
  await act(async () =>
    push({
      ...snapshot,
      themes: [{ ...snapshot.themes[0], name: "Theme from push" }, ...snapshot.themes.slice(1)],
    }),
  );
  expect(menu("Theme")?.textContent).toBe("Theme from push");
  const toggle = container.querySelector<HTMLButtonElement>(
    '[role="switch"][aria-label="Backgrounds"]',
  );
  toggle?.focus();
  await act(async () => toggle?.click());
  // While it turns, it shows where it is going, and says it is busy.
  expect(toggle?.getAttribute("aria-checked")).toBe("false");
  expect(toggle?.getAttribute("aria-disabled")).toBe("true");
  // Past the next frame, where the page takes the focus from what can't hold it.
  await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  expect(document.activeElement).toBe(toggle);
  await act(async () => toggle?.click());
  expect(switched).toEqual([["backgrounds", false]]);
  await act(async () => turned());
  expect(document.activeElement).toBe(toggle);
  expect(toggle?.hasAttribute("aria-disabled")).toBe(false);
});

test("a theme names the quark it comes with only when Matter doesn't ship that quark", async () => {
  const snapshot = appearanceSnapshot();
  const [own] = snapshot.themes;
  if (!own) throw new Error("The fixture has no theme");
  const from = (id: string, name: string, quark: { id: string; title: string }) => ({
    ...own,
    id: `${quark.id}/${id}`,
    name,
    source: "quark" as const,
    quark,
  });
  await act(async () =>
    root.render(
      <ShellAtoms
        bridge={desktopBridge({
          appearance: {
            ...desktopBridge().appearance,
            snapshot: {
              ...snapshot,
              themes: [
                own,
                from("nord", "Nord", { id: "backgrounds", title: "Backgrounds" }),
                from("paper", "Paper", { id: "field-notes", title: "Field Notes" }),
              ],
            },
          },
        })}
      >
        <AppearancePanel
          backgrounds={{ choices: [], of: () => ({ kind: "none" }), report: () => {} }}
          quarks={[
            backgrounds,
            {
              ...backgrounds,
              manifest: {
                ...backgrounds.manifest,
                id: "field-notes",
                title: "Field Notes",
                themes: ["paper"],
                backgrounds: [],
              },
              source: { kind: "folder", path: "/quarks/field-notes" },
            },
          ]}
          onChange={() => {}}
          onPreview={() => {}}
          onReplay={() => {}}
          onOpenQuark={() => {}}
          onQuarkEnabled={() => new Promise<QuarkChange>(() => {})}
        />
      </ShellAtoms>,
    ),
  );
  await open("Theme");
  expect(options()).toEqual(["Tokyo Night", "Nord", "PaperField Notes"]);
});

test("the theme menu shows each theme as the keys reach it, Escape puts the look back, and a pick keeps one", async () => {
  const snapshot = appearanceSnapshot();
  const [own] = snapshot.themes;
  if (!own) throw new Error("The fixture has no theme");
  const nord = { ...own, id: "backgrounds/nord", name: "Nord" };
  const previewed: (string | null)[] = [];
  const kept: string[] = [];
  await act(async () =>
    root.render(
      <ShellAtoms
        bridge={desktopBridge({
          appearance: {
            ...desktopBridge().appearance,
            snapshot: { ...snapshot, themes: [own, nord, ...snapshot.themes.slice(1)] },
          },
        })}
      >
        <AppearancePanel
          backgrounds={{ choices: [], of: () => ({ kind: "none" }), report: () => {} }}
          quarks={[]}
          onChange={(appearance) => kept.push(appearance.theme)}
          onPreview={(appearance) => previewed.push(appearance?.theme ?? null)}
          onReplay={() => {}}
          onOpenQuark={() => {}}
          onQuarkEnabled={() => new Promise<QuarkChange>(() => {})}
        />
      </ShellAtoms>,
    ),
  );
  // Only the dark side's themes: Catppuccin Latte is light.
  await open("Theme");
  expect(options()).toEqual(["Tokyo Night", "Nord"]);
  await press("ArrowDown");
  expect(previewed.at(-1)).toBe("backgrounds/nord");
  expect(kept).toEqual([]);
  await press("Escape");
  expect(previewed.at(-1)).toBeNull();
  expect(kept).toEqual([]);
  await open("Theme");
  await press("ArrowDown");
  await act(async () => (document.activeElement as HTMLElement | null)?.click());
  expect(kept).toEqual(["backgrounds/nord"]);
  expect(previewed.at(-1)).toBeNull();
});

test("a quark's switch keeps the value it asked for while its request waits, though main's state moves first", async () => {
  let turned = () => {};
  const bridge = desktopBridge();
  const draw = (quark: QuarkDescriptor) =>
    act(async () =>
      root.render(
        <ShellAtoms bridge={bridge}>
          <AppearancePanel
            backgrounds={{ choices: [], of: () => ({ kind: "none" }), report: () => {} }}
            quarks={[quark]}
            onChange={() => {}}
            onPreview={() => {}}
            onReplay={() => {}}
            onOpenQuark={() => {}}
            onQuarkEnabled={() =>
              new Promise<QuarkChange>((resolve) => {
                turned = () =>
                  resolve({ ok: true, quarks: { installed: [], building: [], failed: [] } });
              })
            }
          />
        </ShellAtoms>,
      ),
    );
  await draw(backgrounds);
  const toggle = () =>
    container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Backgrounds"]');
  await act(async () => toggle()?.click());
  expect(toggle()?.getAttribute("aria-checked")).toBe("false");
  // Main has turned it off before its answer comes.
  await draw({ ...backgrounds, enabled: false });
  expect(toggle()?.getAttribute("aria-checked")).toBe("false");
  await act(async () => turned());
  expect(toggle()?.getAttribute("aria-checked")).toBe("false");
});
