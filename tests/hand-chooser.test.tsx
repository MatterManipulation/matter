// @vitest-environment jsdom
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act } from "react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import type { Device } from "../src/renderer/bridges.ts";
import type { Connection } from "../src/renderer/connections.ts";
import { FolderChooserSheet } from "../src/renderer/FolderChooser.tsx";
import { type ChooserAsk, choosingAtom } from "../src/renderer/shell/chooser.ts";
import { fileShownAtom } from "../src/renderer/shell/file-sheet.ts";
import { deviceAtom } from "../src/renderer/shell/registry.tsx";
import type { FolderAsk, FolderListing } from "../src/sdk/folders.ts";
import { dismissTop } from "../src/ui/escape-core.ts";
import { buttonIn, press, pressKey, typeInto } from "./page-controls.ts";
import { root, rootPerTest } from "./page-root.ts";

rootPerTest();

const HOME = "/home/person";
/** What each folder holds: a name with an ending is a file. */
const TREE: Record<string, readonly string[]> = {
  "/": ["home", "srv"],
  "/home": ["person"],
  "/srv": [],
  [HOME]: [".config", "repos", "private", "notes.txt"],
  [`${HOME}/repos`]: ["harbor-web", "skylark"],
  [`${HOME}/repos/skylark`]: [],
};
/** The folders whose answer waits until it is let go. */
const slow = new Map<string, () => void>();
/** The computer went away: it answers nothing more. */
let away = false;
/** The folder is too large to read whole: its files aren't reached. */
let stops = false;
const list = async (ask: FolderAsk): Promise<FolderListing> => {
  const path = (ask.path ?? HOME).replace(/^~/, HOME).replace(/\/[^/]+\/\.\.$/, "");
  if (slow.has(path)) await new Promise<void>((done) => slow.set(path, done));
  const names = TREE[path];
  if (away) throw new Error("studio is away.");
  if (path.endsWith("/private")) throw new Error("Matter can't read that folder.");
  if (!names) throw new Error("That folder isn't there.");
  const kindOf = (name: string) => (/\w\.\w/.test(name) ? "file" : "folder");
  return {
    path,
    parent: path === "/" ? null : path.slice(0, path.lastIndexOf("/")) || "/",
    home: HOME,
    separator: "/",
    entries: names
      .filter((name) => ask.hidden || !name.startsWith("."))
      .filter((name) => ask.files || kindOf(name) === "folder")
      .filter((name) => name.startsWith(ask.prefix ?? ""))
      .filter((name) => !stops || kindOf(name) === "folder")
      .map((name) => ({
        name,
        path: `${path === "/" ? "" : path}/${name}`,
        kind: kindOf(name),
      })),
    ...(stops ? { stopped: "slow" } : {}),
  };
};

const answers: (string | null)[] = [];
let registry: AtomRegistry.AtomRegistry;
async function choose(ask: ChooserAsk, several = false) {
  // A phone's page: it is at no computer, and reaches one or two.
  const computers = (several ? ["studio", "laptop"] : ["studio"]).map((id) => ({ id }));
  const device = {
    computers: { snapshot: async () => ({ ok: true, computers }), onChange: () => () => {} },
  } as unknown as Device;
  registry = AtomRegistry.make({ initialValues: [[deviceAtom, device]] });
  registry.set(choosingAtom, {
    id: 1,
    connection: {
      computer: { id: "studio", name: "studio" },
      matter: { folders: { list }, machine: "linux", served: { files: "http://studio/files" } },
    } as unknown as Connection,
    ask,
    answer: (path) => {
      answers.push(path);
      registry.set(choosingAtom, null);
    },
  });
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={registry}>
        <FolderChooserSheet />
      </RegistryContext.Provider>,
    ),
  );
}
const FOLDER: ChooserAsk = { kind: "choose", files: false };

const sheet = () => document.querySelector(".hand-chooser");
const head = () => sheet()?.querySelector("h2")?.textContent;
const under = () => sheet()?.querySelector(".matter-sheet-detail")?.textContent;
const rows = () =>
  [...(sheet()?.querySelectorAll(".hand-chooser-row") ?? [])].map((row) => row.textContent);
const said = () => sheet()?.querySelector(".hand-chooser-said")?.textContent;
const search = () => sheet()?.querySelector('input[type="search"]') as HTMLInputElement;
const tap = (name: string) => press(buttonIn(sheet(), name));
const back = () => act(async () => dismissTop(null));

beforeEach(() => {
  document.documentElement.dataset.hand = "";
  away = false;
  stops = false;
  answers.length = 0;
  slow.clear();
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  delete document.documentElement.dataset.hand;
  vi.useRealTimers();
});

test("in the hand a tap goes into a folder, and the one answer takes the folder shown", async () => {
  await choose(FOLDER);
  expect([head(), under(), rows()]).toEqual(["person", HOME, ["repos", "private"]]);
  await tap("repos");
  await tap("skylark");
  expect([head(), under(), said()]).toEqual([
    "skylark",
    `${HOME}/repos/skylark`,
    "No folders here.",
  ]);
  expect(buttonIn(sheet(), "Cancel")).toBeNull();
  await tap("Choose skylark");
  expect(answers).toEqual([`${HOME}/repos/skylark`]);
});

test("the desk keeps its own form", async () => {
  delete document.documentElement.dataset.hand;
  await choose(FOLDER);
  expect(sheet()).toBeNull();
  expect(document.querySelector<HTMLInputElement>('input[aria-label="Path"]')?.value).toBe(HOME);
});

test("Back empties the search, goes up a folder at a time, and cancels where it opened", async () => {
  await choose(FOLDER);
  await tap("repos");
  await typeInto(search(), "sky");
  expect(rows()).toEqual(["skylark"]);
  await back();
  expect([search().value, rows()]).toEqual(["", ["harbor-web", "skylark"]]);
  await back();
  expect([head(), answers]).toEqual(["person", []]);
  await back();
  expect(answers).toEqual([null]);
});

test("the chevron goes over where it opened, up to the top; a tap beside cancels from anywhere", async () => {
  await choose(FOLDER);
  await tap("Up a folder");
  await tap("Up a folder");
  expect([head(), buttonIn(sheet(), "Up a folder")?.disabled]).toEqual(["/", true]);
  await tap("srv");
  await press(document.querySelector(".dialog-backdrop button"));
  expect(answers).toEqual([null]);
});

test("a folder gone into from a search shows whole", async () => {
  await choose(FOLDER);
  await typeInto(search(), "rep");
  await tap("repos");
  expect([search().value, head(), rows()]).toEqual(["", "repos", ["harbor-web", "skylark"]]);
});

test("a whole path typed goes there on Enter and narrows nothing on the way; a wrong one stays to be put right", async () => {
  await choose(FOLDER);
  await typeInto(search(), "~/repos/sky");
  expect(rows()).toEqual(["repos", "private"]);
  await pressKey("Enter", search());
  expect([head(), said(), search().value]).toEqual([
    "sky",
    "That folder isn't there.",
    "~/repos/sky",
  ]);
  await typeInto(search(), "~/repos/skylark");
  await pressKey("Enter", search());
  expect([head(), search().value]).toEqual(["skylark", ""]);
});

test("a path pasted goes there at once, over a wrong one too", async () => {
  await choose(FOLDER);
  const paste = async (text: string) => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { getData: () => text } });
    await act(async () => void search().dispatchEvent(event));
  };
  await paste("/nowhere");
  expect([said(), search().value]).toEqual(["That folder isn't there.", "/nowhere"]);
  search().select();
  await paste("/srv\n");
  expect([head(), search().value]).toEqual(["srv", ""]);
});

test("hidden files and a search are asked of the folder in the head, not of the one before it", async () => {
  await choose(FOLDER);
  await tap("private");
  await typeInto(search(), "a");
  expect([head(), said()]).toEqual(["private", "Matter can't read that folder."]);
});

test("a save that fails leaves the folder as it is, and says so", async () => {
  await choose({ kind: "save", suggestedName: "deck.pdf" });
  away = true;
  await act(async () => sheet()?.querySelector("form")?.requestSubmit());
  expect([head(), rows()]).toEqual(["person", ["repos", "private", "notes.txt"]]);
  expect(sheet()?.textContent).toContain("studio is away.");
  expect(answers).toEqual([]);
});

test("a save into a folder read only in part says it couldn't check the name, and stays", async () => {
  await choose({ kind: "save", suggestedName: "notes.txt" });
  stops = true;
  await act(async () => sheet()?.querySelector("form")?.requestSubmit());
  expect(answers).toEqual([]);
  expect(sheet()?.textContent).toContain(
    "Matter couldn't check whether notes.txt is there already",
  );
});

test("a folder shown in its parent is marked, and still opens by a tap", async () => {
  await choose({ kind: "show", path: `${HOME}/repos` });
  expect(sheet()?.querySelector('[aria-current="true"]')?.textContent).toBe("repos");
  await tap("repos");
  expect(head()).toBe("repos");
});

test("an unreadable folder says so in its own place, can't be chosen, and goes back", async () => {
  await choose(FOLDER);
  await tap("private");
  expect([head(), said(), rows()]).toEqual(["private", "Matter can't read that folder.", []]);
  expect(buttonIn(sheet(), "Choose private")?.disabled).toBe(true);
  await back();
  expect([head(), rows()]).toEqual(["person", ["repos", "private"]]);
  expect(answers).toEqual([]);
});

test("a slow folder says it is being read, once the wait is worth a line", async () => {
  await choose(FOLDER);
  vi.useFakeTimers();
  slow.set(`${HOME}/repos`, () => {});
  await tap("repos");
  expect([head(), rows()]).toEqual(["person", ["repos", "private"]]);
  await act(async () => vi.advanceTimersByTime(400));
  expect([head(), said(), rows()]).toEqual(["repos", "Reading this folder", []]);
  await act(async () => slow.get(`${HOME}/repos`)?.());
  expect([said(), rows()]).toEqual([undefined, ["harbor-web", "skylark"]]);
});

test("Home and hidden files are in its more, and the computer is named where there are several", async () => {
  await choose(FOLDER, true);
  expect(under()).toBe(`studio${HOME}`);
  await tap("repos");
  const pick = async (label: string) => {
    await tap("More");
    const items = [...document.querySelectorAll('.matter-sheets [role^="menuitem"]')];
    await press(items.find((item) => item.textContent?.includes(label)));
  };
  await pick("Home");
  expect(head()).toBe("person");
  await pick("Show hidden files");
  expect(rows()).toEqual([".config", "repos", "private"]);
});

test("a file is chosen by a tap, with no answer at the foot", async () => {
  await choose({ kind: "choose", files: true });
  expect(sheet()?.querySelector(".hand-chooser-foot")).toBeNull();
  await tap("notes.txt");
  expect(answers).toEqual([`${HOME}/notes.txt`]);
});

test("saving keeps the name over the answer, and asks before it replaces, which a second tap at Save doesn't answer", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  await choose({ kind: "save", suggestedName: "deck.pdf" });
  const name = sheet()?.querySelector<HTMLInputElement>('input[aria-label="Name"]');
  expect(name?.value).toBe("deck.pdf");
  await tap("notes.txt");
  expect(name?.value).toBe("notes.txt");
  await act(async () => name?.form?.requestSubmit());
  expect(answers).toEqual([]);
  await press(buttonIn(document, "Replace"));
  expect(answers).toEqual([]);
  await act(async () => void vi.advanceTimersByTime(700));
  await press(buttonIn(document, "Replace"));
  expect(answers).toEqual([`${HOME}/notes.txt`]);
});

test("a file shown in its folder is marked, opens by a tap, and its path is copied", async () => {
  await choose({ kind: "show", path: `${HOME}/notes.txt` });
  expect([head(), sheet()?.querySelector('[aria-pressed="true"]')?.textContent]).toEqual([
    "person",
    "notes.txt",
  ]);
  expect(buttonIn(sheet(), "Copy path")?.disabled).toBe(false);
  await tap("notes.txt");
  expect(registry.get(fileShownAtom)?.name).toBe("notes.txt");
});
