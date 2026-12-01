// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, test } from "vitest";
import { PublishedPaletteView } from "../src/renderer/palette/Palette.tsx";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { useShortcuts } from "../src/renderer/shortcuts/use-shortcuts.tsx";
import { EMPTY_AREA, type WindowArea } from "../src/renderer/window-area.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { parseShortcut, shortcutText } from "../src/sdk/shortcuts.ts";
import { drawnForFind } from "../src/ui/conversation/find-owner.ts";
import { desktopBridge } from "./bridge-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let root: Root;
let container: HTMLDivElement;
let registry: ReturnType<typeof useShortcuts>;
let changeFront: (front: WindowArea["active"]) => void;
let closeWindows: () => void;
let showPalette: () => void;
let changeQuarks: (quarks: QuarkDescriptor[]) => void;
let output: string[];
let changeElsewhere: (elsewhere: { computer: string; name: string } | undefined) => void;
let makeCompact: (compact: boolean) => void;
const quark = {
  installation: "notes-install",
  source: { kind: "folder", path: "/quarks/notes" },
  enabled: true,
  status: "ready",
  manifest: {
    id: "notes",
    title: "Notes",
    commands: [
      { key: "focus", title: "Focus notes", keys: ["Alt+F"] },
      {
        key: "add",
        title: "Add note",
        keys: ["Alt+A"],
        action: { run: { service: "notes.notes", member: "add" } },
      },
      {
        key: "open",
        title: "Open notes",
        keys: ["Alt+O"],
        action: { open: "list", params: { new: true } },
      },
      {
        key: "field",
        title: "In fields",
        keys: ["Alt+I"],
        inFields: true,
        action: { run: { service: "notes.notes", member: "inside" } },
      },
    ],
  },
} as QuarkDescriptor;
function Shell() {
  const [area, setArea] = useState<WindowArea>({
    ...EMPTY_AREA,
    open: ["quark:notes", "quark:notes#2", "settings"],
    active: "quark:notes",
    quarks: {
      "quark:notes": { quarkId: "notes", number: 1 },
      "quark:notes#2": { quarkId: "notes", number: 2 },
    },
  });
  changeFront = (front) => setArea((now) => ({ ...now, active: front }));
  closeWindows = () => setArea(EMPTY_AREA);
  const [palette, setPalette] = useState(false);
  showPalette = () => setPalette(true);
  const [quarks, setQuarks] = useState([quark]);
  changeQuarks = setQuarks;
  const [elsewhere, setElsewhere] = useState<{ computer: string; name: string }>();
  changeElsewhere = setElsewhere;
  const [compact, setCompact] = useState(false);
  makeCompact = setCompact;
  registry = useShortcuts({
    quarks,
    area,
    mac: true,
    shows: true,
    compact,
    matter: {
      palette: () => output.push("palette"),
      settings: () => output.push("settings"),
      away: () => output.push("away"),
    },
    perform: (target) => output.push(JSON.stringify(target)),
    elsewhere,
  });
  return (
    <>
      <input aria-label="Message" />
      {palette && (
        <PublishedPaletteView
          compact={compact}
          quarks={quarks}
          commands={registry.searched}
          mac
          backgrounds={[]}
          uses={new Map()}
          iconOf={() => undefined}
          onRun={(_entry, action) => {
            if (action.target.kind === "command") registry.search(action.target.command);
          }}
          onClose={() => {}}
        />
      )}
    </>
  );
}
const key = async (key: string, extra = {}, target: EventTarget = document.body) => {
  const event = new KeyboardEvent("keydown", {
    key,
    altKey: true,
    bubbles: true,
    cancelable: true,
    ...extra,
  });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event;
};
beforeEach(async () => {
  output = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <ShellAtoms
        bridge={desktopBridge({
          viewPreferences: {
            snapshot: { ok: true, preferences: {} },
            save: async () => {},
            restoreDefaults: async () => ({ ok: true, preferences: {} }),
          },
        })}
      >
        <Shell />
      </ShellAtoms>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

test("rebinding fires the new press and leaves the old press alone", async () => {
  const command = registry.bound.find((b) => b.command.key === "palette")?.command;
  if (!command) throw new Error("Palette command missing");
  const chord = parseShortcut("Alt+P");
  if (typeof chord === "string") throw new Error(chord);
  await act(async () => registry.rebind(command, [chord]));
  expect((await key("k", { altKey: false, metaKey: true })).defaultPrevented).toBe(false);
  expect((await key("p")).defaultPrevented).toBe(true);
  expect(output).toEqual(["palette"]);
  await act(async () => registry.keepBindings([]));
  expect((await key("p")).defaultPrevented).toBe(false);
});

test("a field keeps typed keys, while inFields commands run", async () => {
  const field = container.querySelector("input");
  if (!field) throw new Error("Message field missing");
  const typed = await key("a", {}, field);
  // jsdom has no native editing default; a non-prevented event leaves it to the field.
  if (!typed.defaultPrevented) field.value += "a";
  expect(field.value).toBe("a");
  expect(output).toEqual([]);
  await key("i", {}, field);
  expect(output).toEqual([
    JSON.stringify({
      kind: "commandRun",
      quark: "notes",
      service: "notes.notes",
      member: "inside",
    }),
  ]);
});

test("modal, composing, consumed and repeated presses never run commands", async () => {
  const modal = document.createElement("div");
  modal.setAttribute("aria-modal", "true");
  document.body.append(modal);
  await key("a");
  await key("i", {}, modal);
  modal.remove();
  await key("a", { isComposing: true });
  await key("a", { keyCode: 229 });
  await key("a", { repeat: true });
  const consumed = (event: Event) => event.preventDefault();
  container.addEventListener("keydown", consumed);
  await key("a", {}, container);
  container.removeEventListener("keydown", consumed);
  expect(output).toEqual([]);
  await key("a");
  expect(output).toHaveLength(1);
});

test("only the front window's registered command runs and stale releases keep the new lease", async () => {
  const listed = () => registry.candidates.some((b) => b.command.key === "focus");
  expect(listed()).toBe(false);
  let stale = () => {};
  let release = () => {};
  await act(async () => {
    stale = registry.register("quark:notes", "focus", () => output.push("old"));
    release = registry.register("quark:notes", "focus", () => output.push("new"));
  });
  await act(async () => stale());
  expect(listed()).toBe(true);
  await key("f");
  await act(async () => changeFront("quark:notes#2"));
  expect(listed()).toBe(false);
  await key("f");
  await act(async () => registry.register("quark:notes#2", "focus", () => output.push("second")));
  expect(listed()).toBe(true);
  await key("f");
  await act(async () => changeFront("quark:notes"));
  await act(async () => release());
  expect(listed()).toBe(false);
  await key("f");
  expect(output).toEqual(["new", "second"]);
});

test.each(["behind Settings", "without windows"])(
  "the palette lists and runs a running quark's open and run commands %s; keys stay in front",
  async (place) => {
    await act(async () => registry.register("quark:notes", "focus", () => output.push("focus")));
    const windowCommand = registry.candidates.find((b) => b.command.key === "focus")?.command;
    if (!windowCommand) throw new Error("Window command missing");
    await act(async () => (place === "behind Settings" ? changeFront("settings") : closeWindows()));
    for (const press of ["o", "a", "f"]) expect((await key(press)).defaultPrevented).toBe(false);
    await act(async () => registry.run(windowCommand));
    expect(output).toEqual([]);
    await act(async () => showPalette());
    const option = (title: string) =>
      [...container.querySelectorAll<HTMLElement>('[role="option"]')].find((row) =>
        row.textContent?.startsWith(title),
      );
    expect(option("Focus notes")).toBeUndefined();
    for (const title of ["Open notes", "Add note"]) {
      const row = option(title);
      if (!row) throw new Error(`Palette command missing: ${title}`);
      await act(async () => row.click());
    }
    expect(output).toEqual([
      JSON.stringify({ kind: "place", quark: "notes", view: "list", params: { new: true } }),
      JSON.stringify({ kind: "commandRun", quark: "notes", service: "notes.notes", member: "add" }),
    ]);
  },
);

test("the palette writes each command's keys beside it, as the person set them", async () => {
  await act(async () => showPalette());
  const keys = (title: string) =>
    [...container.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((row) => row.textContent?.startsWith(title))
      ?.querySelector("kbd")?.textContent;
  expect(keys("Open Settings")).toBe("⌘,");
  expect(keys("Add note")).toBe("⌥A");
  // Ask Matter is no command: it has no keys to show.
  expect(keys("Ask Matter")).toBeUndefined();
});

test("a stopped or removed quark loses its commands; run and open use the shell paths", async () => {
  await key("a");
  await key("o");
  expect(output).toEqual([
    JSON.stringify({ kind: "commandRun", quark: "notes", service: "notes.notes", member: "add" }),
    JSON.stringify({ kind: "place", quark: "notes", view: "list", params: { new: true } }),
  ]);
  await act(async () => changeQuarks([{ ...quark, status: "stopping" }]));
  await key("a");
  await key("o");
  const stopped = registry.bound.find((b) => b.command.key === "add");
  expect(stopped).toBeDefined();
  expect(registry.candidates.some((b) => b.command.id === stopped?.command.id)).toBe(false);
  if (!stopped) throw new Error("Stopped command missing");
  await act(async () => registry.rebind(stopped.command, []));
  expect(registry.bound.find((b) => b.command.id === stopped.command.id)?.chords).toEqual([]);
  await act(async () => changeQuarks([]));
  await key("a");
  expect(output).toHaveLength(2);
});

test("in another computer's window, its quark's open key opens there and its run key says where it is done", async () => {
  toast.dismiss();
  await act(async () => changeElsewhere({ computer: "studio-id", name: "studio" }));
  await key("o");
  await key("a");
  expect(output).toEqual([
    JSON.stringify({
      kind: "place",
      quark: "notes",
      view: "list",
      params: { new: true },
      computer: "studio-id",
    }),
  ]);
  expect(
    toast
      .getToasts()
      .some((shown) => "title" in shown && shown.title === "This is done in Matter on studio."),
  ).toBe(true);
  toast.dismiss();
});

test("a built manifest's open command reaches the shell with its exact params", async () => {
  const command = registry.candidates.find((b) => b.command.key === "open")?.command;
  if (!command) throw new Error("Open command missing");
  await act(async () => registry.run(command));
  expect(output).toEqual([
    JSON.stringify({ kind: "place", quark: "notes", view: "list", params: { new: true } }),
  ]);
});

const pagePress = (key: string, code: string, held: { metaKey?: true; altKey?: true } = {}) => ({
  key,
  code,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...held,
});

test("what works while typing works from inside a web page, all but Find, which there is the page's own", async () => {
  const keysOf = (id: string) =>
    registry.bound.find((b) => b.command.id === id)?.chords.map(shortcutText) ?? [];
  expect(keysOf("matter:find")).not.toEqual([]);
  for (const key of [...keysOf("matter:palette"), ...keysOf("matter:settings"), "Alt+I"])
    expect(registry.pageKeys).toContain(key);
  // Find's keys, and a command that doesn't run while typing, stay the page's.
  for (const key of [...keysOf("matter:find"), "Alt+F", "Alt+A"])
    expect(registry.pageKeys).not.toContain(key);
  const find = registry.bound.find((b) => b.command.id === "matter:find")?.command;
  const chord = parseShortcut("Alt+Z");
  if (!find || typeof chord === "string") throw new Error("Find missing");
  await act(async () => registry.rebind(find, [chord]));
  expect(registry.pageKeys).not.toContain("Alt+Z");
  // Were main to send it all the same, it would run nothing.
  await act(async () => registry.fromPage(pagePress("z", "KeyZ", { altKey: true }), container));
  expect(output).toEqual([]);
});

test("a press in a web page runs Matter's command there, unless a dialog holds Matter's keys", async () => {
  const slot = container.appendChild(document.createElement("div"));
  const search = pagePress("k", "KeyK", { metaKey: true });
  await act(async () => registry.fromPage(search, slot));
  expect(output).toEqual(["palette"]);
  await act(async () => registry.fromPage(pagePress("i", "KeyI", { altKey: true }), slot));
  expect(output).toHaveLength(2);
  expect(output[1]).toContain("inside");
  // A dialog in another window holds only that window's keys.
  const elsewhere = document.body.appendChild(document.createElement("div"));
  elsewhere.dataset.windowId = "settings";
  elsewhere.innerHTML = '<div aria-modal="true"></div>';
  await act(async () => registry.fromPage(search, slot));
  expect(output).toHaveLength(3);
  elsewhere.remove();
  // One over all of Matter holds every key.
  const over = document.body.appendChild(document.createElement("div"));
  over.setAttribute("aria-modal", "true");
  await act(async () => registry.fromPage(search, slot));
  expect(output).toHaveLength(3);
  over.remove();
});

test("the search box lists what it can run: never its own command, and Find only while a conversation is in the window in front, found there", async () => {
  await act(async () => showPalette());
  const option = (title: string) =>
    [...container.querySelectorAll<HTMLElement>('[role="option"]')].find((row) =>
      row.textContent?.startsWith(title),
    );
  expect(option("Open notes")).toBeDefined();
  expect(option("Search Matter")).toBeUndefined();
  expect(option("Find in the conversation")).toBeUndefined();
  // A conversation in the window in front, as Matter marks it.
  const front = document.createElement("div");
  front.setAttribute("role", "dialog");
  front.setAttribute("aria-current", "true");
  const conversation = document.createElement("div");
  front.append(conversation);
  document.body.append(front);
  const found: string[] = [];
  const forget = drawnForFind(conversation, () => found.push("find"));
  await act(async () => changeFront("quark:notes#2"));
  const find = option("Find in the conversation");
  if (!find) throw new Error("Find isn't listed");
  await act(async () => find.click());
  expect(found).toEqual(["find"]);
  forget();
  front.remove();
});

test("Matter's keys as its menu names them leave out those the quark in front has taken", async () => {
  const add = registry.bound.find((b) => b.command.key === "add")?.command;
  if (!add) throw new Error("Notes' add missing");
  const mod = parseShortcut("Mod+K");
  if (typeof mod === "string") throw new Error(mod);
  expect(registry.label("palette")).toBe("⌘K");
  // Notes, in front, takes Search Matter's keys.
  await act(async () => registry.rebind(add, [mod]));
  expect(registry.label("palette")).toBe("");
  expect(registry.matterKeys.find((b) => b.command.key === "palette")?.chords).toEqual([]);
  // Behind another window, they are Matter's again.
  await act(async () => changeFront("settings"));
  expect(registry.label("palette")).toBe("⌘K");
});

test("one window under one row has no tray: putting windows away answers neither its keys nor the search box", async () => {
  const away = () =>
    [...container.querySelectorAll<HTMLElement>('[role="option"]')].some((row) =>
      row.textContent?.startsWith("Put windows away"),
    );
  await act(async () => showPalette());
  expect(away()).toBe(true);
  await key("d", { altKey: false, ctrlKey: false, metaKey: true, shiftKey: true });
  expect(output).toEqual(["away"]);
  await act(async () => makeCompact(true));
  expect(away()).toBe(false);
  await key("d", { altKey: false, ctrlKey: false, metaKey: true, shiftKey: true });
  expect(output).toEqual(["away"]);
});
