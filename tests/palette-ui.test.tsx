import { RegistryContext } from "@effect/atom-react/RegistryContext";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { shellValues } from "../src/renderer/shell/registry.tsx";
import { desktopBridge } from "./bridge-fixture.ts";
// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { PaletteEntry } from "../src/renderer/palette/entries.ts";
import { Palette, PublishedPaletteView } from "../src/renderer/palette/Palette.tsx";
import { everyPaletteAtom, publishedPaletteAtom } from "../src/renderer/palette/published.ts";
import type { PaletteChange, PaletteIndex } from "../src/sdk/palette.ts";
import { HERE } from "./window-fixture.ts";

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

const entry = (id: string, title: string): PaletteEntry => ({
  id,
  section: "items",
  title,
  kind: "Session",
  actions: [{ id: "", title: "Open", target: { kind: "conversation" } }],
});
/** The names of the sections shown, as the person reads them. */
const groupNames = () =>
  [...document.querySelectorAll('[role="listbox"] [role="group"]')]
    .map((group) => document.getElementById(group.getAttribute("aria-labelledby") ?? ""))
    .filter((label) => label && !label.hidden)
    .map((label) => label?.textContent);
const field = () =>
  document.querySelector<HTMLInputElement>(
    '[role="dialog"][aria-label="Search Matter"] [role="combobox"][aria-label="Search Matter"]',
  ) as HTMLInputElement;

test("the row first selected stays selected when a better one is published above it", async () => {
  const ran: string[] = [];
  const show = (entries: PaletteEntry[]) =>
    act(async () =>
      root.render(
        <Palette
          entries={entries}
          uses={new Map()}
          iconOf={() => undefined}
          initial="deploy"
          onRun={(picked) => ran.push(picked.id)}
          onClose={() => {}}
        />,
      ),
    );
  await show([entry("a", "Deploy the docs")]);
  // A quark publishes a better match while the person looks at the first.
  await show([entry("b", "Deploy"), entry("a", "Deploy the docs")]);
  await act(async () => {
    field().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
  expect(ran).toEqual(["a"]);
});

test("a word typed lists the best match first and selected, whatever its section, and Enter runs it", async () => {
  const ran: string[] = [];
  const arrange = (id: string, label: string): PaletteEntry => ({
    id,
    section: "actions",
    title: `Arrange windows: ${label}`,
    kind: "Action",
    keywords: ["layout", "tile"],
    actions: [{ id: "", title: "Arrange", target: { kind: "conversation" } }],
  });
  const entries = [
    arrange("stack", "Main + stack"),
    arrange("columns", "Columns"),
    { ...entry("latte", "Catppuccin Latte"), kind: "Theme" },
    // Found by a word of its own, so above the theme but a fainter match.
    { ...arrange("warm", "Warm"), keywords: ["latte tones"] },
  ];
  await act(async () =>
    root.render(
      <Palette
        entries={entries}
        uses={new Map()}
        iconOf={() => undefined}
        initial="latte"
        onRun={(picked) => ran.push(picked.id)}
        onClose={() => {}}
      />,
    ),
  );
  // "latte" is no match for the layout actions' words: the theme it names leads,
  // above the action it is only a word of, in one list with no sections.
  const options = [...document.querySelectorAll('[role="option"]')];
  const shown = options.map((option) => option.textContent ?? "");
  expect(shown.map((text) => text.includes("Main + stack"))).not.toContain(true);
  expect(shown[0]).toContain("Catppuccin Latte");
  expect(shown[1]).toContain("Arrange windows: Warm");
  expect(options[0]?.getAttribute("aria-selected")).toBe("true");
  expect(groupNames()).toEqual([]);
  await act(async () => {
    field().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
  expect(ran).toEqual(["latte"]);
});

test("with nothing typed, the sections show, each by its name", async () => {
  await act(async () =>
    root.render(
      <Palette
        entries={[
          { ...entry("a", "New session"), section: "actions", kind: "Action" },
          entry("i", "Fix the session bug"),
        ]}
        uses={new Map()}
        iconOf={() => undefined}
        onRun={() => {}}
        onClose={() => {}}
      />,
    ),
  );
  expect(groupNames()).toEqual(["Actions", "Items"]);
});

test("a quark's index removed before an older snapshot answers stays removed", async () => {
  let answer: (all: PaletteIndex[]) => void = () => {};
  let push: (change: PaletteChange) => void = () => {};
  const index = (quark: string): PaletteIndex => ({
    quark,
    installation: `inst-${quark}`,
    revision: "r",
    generation: 1,
    entries: [],
  });
  const bridge = desktopBridge({
    palette: {
      snapshot: () => new Promise((resolve) => (answer = resolve)),
      subscribe: (listener) => {
        push = listener;
        return () => {};
      },
      run: async () => ({ ok: true }),
    },
  });
  const registry = AtomRegistry.make({ initialValues: shellValues(bridge) });
  const stop = registry.mount(publishedPaletteAtom(HERE));
  push({ quark: "code", gone: true });
  push(index("notes"));
  answer([index("code"), index("board")]);
  // The answer reaches the atom a turn of the event loop later.
  await new Promise((resolve) => setImmediate(resolve));
  expect(
    registry
      .get(publishedPaletteAtom(HERE))
      .map((each) => each.quark)
      .sort(),
  ).toEqual(["board", "notes"]);
  stop();
});

test("a theme is found by its name and used with Enter, after what the quarks publish at rest", async () => {
  const notes = {
    installation: "inst-notes",
    enabled: true,
    status: "ready",
    source: { kind: "marketplace" },
    manifest: { id: "notes", title: "Notes", version: "1.0.0" },
  } as never;
  const ran: unknown[] = [];
  let push = (_: PaletteChange) => {};
  const bridge = desktopBridge({
    palette: {
      snapshot: async () => [
        {
          quark: "notes",
          installation: "inst-notes",
          revision: "r",
          generation: 1,
          entries: [
            {
              id: "today",
              title: "Today",
              kind: "Note",
              target: { kind: "place", view: "note", params: {} },
            },
          ],
        },
      ],
      subscribe: (listener) => {
        push = listener;
        return () => {};
      },
      run: async () => ({ ok: true }),
    },
    // The computer's own quarks, which its published entries are of.
    state: async () => ({
      quarks: [notes],
      permissions: { installations: {}, seeWindows: true },
      hostStatus: "ready",
    }),
  });
  const registry = AtomRegistry.make({ initialValues: shellValues(bridge) });
  const stop = registry.mount(everyPaletteAtom);
  const show = (initial: string) =>
    act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <PublishedPaletteView
            compact={false}
            key={initial}
            quarks={[notes]}
            backgrounds={[]}
            mac
            uses={new Map()}
            iconOf={() => undefined}
            initial={initial}
            onRun={(_, action) => ran.push(action.target)}
            onClose={() => {}}
          />
        </RegistryContext.Provider>,
      ),
    );
  const options = () =>
    [...document.querySelectorAll('[role="listbox"][aria-label="Results"] [role="option"]')].map(
      (option) => option.textContent ?? "",
    );
  await show("");
  await act(async () => {});
  const atRest = options();
  const today = atRest.findIndex((text) => text.includes("Today"));
  // Both show at rest, what the quark published first.
  expect(today).toBeGreaterThanOrEqual(0);
  expect(atRest.findIndex((text) => text.includes("Tokyo Night"))).toBeGreaterThan(today);
  await show("catppuccin");
  expect(options()[0]).toContain("Catppuccin Latte");
  await act(async () => {
    field().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
  expect(ran).toEqual([{ kind: "theme", theme: "catppuccin-latte" }]);
  await show("");
  await act(async () => push({ quark: "notes", gone: true }));
  expect(options().some((text) => text.includes("Today"))).toBe(false);
  stop();
});
