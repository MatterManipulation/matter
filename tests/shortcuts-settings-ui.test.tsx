// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { commandKey } from "../src/renderer/command-key.ts";
import { ShortcutsSettings } from "../src/renderer/settings/ShortcutsSettings.tsx";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { ShortcutsContext, useShortcuts } from "../src/renderer/shortcuts/use-shortcuts.tsx";
import { EMPTY_AREA } from "../src/renderer/window-area.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { desktopBridge } from "./bridge-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let root: Root;
let container: HTMLDivElement;
function Settings() {
  const shortcuts = useShortcuts({
    quarks: [
      {
        installation: "terminal-install",
        enabled: true,
        status: "ready",
        run: "none",
        manifest: {
          id: "terminal",
          title: "Terminal",
          commands: [
            {
              key: "new",
              title: "New terminal",
              keys: ["Alt+T"],
              action: { open: "list", params: { new: true } },
            },
          ],
        },
      } as QuarkDescriptor,
      ...["Notes", "Tasks"].map(
        (title) =>
          ({
            installation: `${title.toLowerCase()}-install`,
            revision: "fixture",
            source: { kind: "folder", path: `/quarks/${title.toLowerCase()}` },
            enabled: true,
            status: "ready",
            run: "none",
            manifest: {
              id: title.toLowerCase(),
              title,
              version: "1",
              kit: "2026.11.30.05",
              icon: "N",
              description: "Commands with duplicate titles",
              operations: [],
              commands: [{ key: "open", title: "Open", keys: [] }],
            },
          }) as QuarkDescriptor,
      ),
    ],
    area: EMPTY_AREA,
    mac: false,
    shows: true,
    compact: false,
    matter: { palette() {}, settings() {}, away() {} },
    perform() {},
  });
  return (
    <ShortcutsContext.Provider value={shortcuts}>
      <ShortcutsSettings command={commandKey("linux")} />
      <button type="button" onClick={() => shortcuts.keepBindings([])}>
        Restore
      </button>
    </ShortcutsContext.Provider>
  );
}
beforeEach(async () => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <ShellAtoms bridge={desktopBridge()}>
        <Settings />
      </ShellAtoms>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
const button = (name: string) => {
  const found = [...container.querySelectorAll("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent) === name,
  );
  if (!found) throw new Error(`No button: ${name}`);
  return found;
};
const click = (element: HTMLElement) =>
  act(async () => {
    element.focus();
    element.click();
  });
const press = (element: HTMLElement, key: string, extra = {}) =>
  act(async () => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra }),
    );
  });

test("Shortcuts lists Matter's menu as the command key twice, with nothing to change it", () => {
  const matter = container.querySelector('section[aria-label="Matter"]');
  const first = matter?.querySelector("fieldset");
  const label = document.getElementById(first?.getAttribute("aria-labelledby") ?? "");
  expect(label?.textContent).toBe("Matter's menu");
  expect(first?.textContent).toBe("Matter's menuCtrl twice");
  expect(first?.querySelector("button")).toBeNull();
});

test("Shortcuts' rows of each owner sit in one card under a quiet name, never a heading of their own", () => {
  expect([...container.querySelectorAll("h1, h2, h3, h4, [role='heading']")]).toEqual([]);
  expect(container.querySelector('section[aria-label="Terminal"]')?.textContent).toContain(
    "Terminal",
  );
});

test("a grouped command uses its own title, with the owner still naming its control", () => {
  const group = container.querySelector('section[aria-label="Terminal"]');
  const row = group?.querySelector("fieldset");
  const label = document.getElementById(row?.getAttribute("aria-labelledby") ?? "");
  expect(label?.textContent).toBe("New terminal");
  expect(button("Change shortcut for New terminal (Terminal)").textContent).toBe("Alt+T");
});

test("the status line asks for keys while recording and is empty once it ends", async () => {
  const status = () => container.querySelector<HTMLElement>('[role="status"]')?.textContent;
  expect(status()).toBe("");
  await click(button("Change shortcut for New terminal (Terminal)"));
  expect(status()).toContain("Press keys for New terminal");
  await act(async () => button("Restore").focus());
  expect(status()).toBe("");
});

test("keys taken from another command warn on that row, and Undo puts every binding back", async () => {
  const palette = () => button("Change shortcut for Search Matter");
  const find = () => button("Change shortcut for Find in the conversation");
  const row = (name: string) => button(`Change shortcut for ${name}`).closest("fieldset");
  await click(palette());
  await press(palette(), "f", { ctrlKey: true });
  expect(palette().textContent).toBe("Ctrl+F");
  expect(row("Find in the conversation")?.textContent).toContain("Ctrl+F now runs Search Matter.");
  expect(row("Search Matter")?.textContent).not.toContain("now runs");
  const undo = button("Undo for Find in the conversation");
  await act(async () => undo.focus());
  await click(undo);
  expect(palette().textContent).toBe("Ctrl+K");
  expect(find().textContent).toBe("Ctrl+F");
  expect(container.textContent).not.toContain("now runs");
  expect(container.textContent).not.toContain("Undo");
  // Undo goes with its warning: the focus stays on the row, on its shortcut.
  expect(document.activeElement).toBe(find());
});

test("Undo is the last change's: an earlier change's warning stays, with no Undo", async () => {
  const palette = () => button("Change shortcut for Search Matter");
  const settings = () => button("Change shortcut for Open Settings");
  await click(palette());
  await press(palette(), "f", { ctrlKey: true });
  await click(settings());
  await press(settings(), "s", { altKey: true });
  expect(container.textContent).toContain("Ctrl+F now runs Search Matter.");
  expect(container.textContent).not.toContain("Undo");
});

test("duplicate command titles keep their owners in their controls' accessible names", async () => {
  for (const owner of ["Notes", "Tasks"]) {
    const control = button(`Change shortcut for Open (${owner})`);
    await click(control);
    await press(control, owner === "Notes" ? "n" : "t", { altKey: true });
  }
  expect(button("Change shortcut for Open (Notes)").textContent).toBe("Alt+N");
  expect(button("Change shortcut for Open (Tasks)").textContent).toBe("Alt+T");
});

test("record, cancel, clear, conflict and restore keep the chosen bindings visible", async () => {
  const terminal = () => button("Change shortcut for New terminal (Terminal)");
  await click(terminal());
  await press(terminal(), "k", { ctrlKey: true });
  expect(terminal().textContent).toBe("Ctrl+K");
  expect(container.textContent).toContain("Ctrl+K now runs New terminal (Terminal).");
  await click(terminal());
  await press(terminal(), "Escape");
  expect(terminal().textContent).toBe("Ctrl+K");
  await click(terminal());
  await press(terminal(), "Backspace");
  expect(terminal().textContent).toBe("None");
  expect(container.textContent).not.toContain("now runs");
  await click(terminal());
  await press(terminal(), "x", { altKey: true });
  await click(button("Restore"));
  expect(terminal().textContent).toBe("Alt+T");
});
