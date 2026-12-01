// @vitest-environment jsdom
// A window's acts (`WindowActions`): said once by its view, drawn where the
// view puts them on a computer and in the pill's sheet on a compact page.
import {
  type MenuGroups,
  ModalBackdrop,
  ModalPanel,
  ProblemNotice,
  WindowActions as ViewActions,
} from "@matter/ui";
import { dismissTop, type Hand, HandContext, NO_HAND } from "@matter/ui/host";
import { act, type ComponentProps, type ReactNode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ShownWindow, type WindowActions, WindowContents } from "../src/renderer/ShownWindow.tsx";
import { windowFrame } from "../src/renderer/WindowFrame.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Acts = ComponentProps<typeof ViewActions>;

let container: HTMLDivElement;
let root: Root;
let did: string[];
let finger: boolean;
beforeEach(() => {
  did = [];
  finger = false;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: finger && query.includes("coarse"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const noop = () => {};
const pick = (name: string) => () => did.push(name);
const frameActs: WindowActions = {
  change: noop,
  raise: noop,
  focusEntered: noop,
  minimize: noop,
  toggleFocus: noop,
  close: noop,
  navigate: noop,
  about: noop,
  showOn: noop,
  swap: { start: noop, move: noop, finish: noop, cancel: noop, keyDown: noop },
  showAsks: () => noop,
};
const draw = (view: ReactNode, compact: boolean, hand = NO_HAND) =>
  act(async () =>
    root.render(
      <HandContext.Provider value={hand}>
        <WindowContents.Provider value={() => view}>
          <ShownWindow
            compact={compact}
            keys={{ publish: { label: "⇧⌘P", keys: "Shift+Meta+P" } }}
            id="quark:notes"
            title="Notes"
            tabs={["quark:notes"]}
            titles={{ "quark:notes": { quark: "Notes" } }}
            active
            inSight
            band={100}
            tiled
            zoomed={false}
            hidden={false}
            flashing={false}
            geometry={{ x: 0, y: 0, width: 360, height: 700 }}
            sidebarCollapsed={false}
            sidebarWidth={undefined}
            endPanelCollapsed={false}
            endPanelWidth={undefined}
            back={undefined}
            quark="notes"
            actions={frameActs}
          />
        </WindowContents.Provider>
      </HandContext.Provider>,
    ),
  );
const acts = (given: Acts, compact: boolean) => draw(<ViewActions {...given} />, compact);

const header = () => container.querySelector("header") as HTMLElement;
const body = () => container.querySelector(".floating-window-body") as HTMLElement;
const pill = () =>
  header().querySelector<HTMLButtonElement>('button[aria-label="More for Notes"]') as HTMLElement;
const menus = () => [...document.querySelectorAll<HTMLElement>('[role="menu"]')];
const rowName = (row: Element) => row.querySelector(".matter-action-label")?.textContent;
const rows = () =>
  [...document.querySelectorAll<HTMLElement>('[role="menu"] [role^="menuitem"]')].map(rowName);
const row = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menu"] [role^="menuitem"]')].find(
    (each) => rowName(each) === name,
  );
const button = (name: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLElement>("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent) === name,
  );
const described = (element: Element | undefined) =>
  document.getElementById(element?.getAttribute("aria-describedby") ?? "")?.textContent ??
  element?.getAttribute("aria-description");
/** A press by a pointer: a click with no pointer is the keyboard's. */
const press = (element: Element | null | undefined) =>
  act(async () => {
    element?.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  });
const key = (name: string) =>
  act(async () =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
    ),
  );
const back = async () => {
  let met: string | undefined;
  await act(async () => {
    met = dismissTop(windowFrame("quark:notes") ?? null);
  });
  return met;
};

const LEAD: NonNullable<Acts["lead"]> = {
  label: "Publish",
  onSelect: pick("publish"),
  keys: { key: "publish", window: true },
};
const MORE: MenuGroups = [
  [
    { label: "Save draft", onSelect: pick("draft"), disabled: "Nothing has changed" },
    { label: "Print", onSelect: pick("print"), detail: "On paper" },
    {
      kind: "submenu",
      label: "Open in",
      groups: [[{ label: "Files", onSelect: pick("files") }]],
    },
  ],
  [{ label: "Delete note…", danger: true, onSelect: pick("delete") }],
];

test("on a computer the lead act is a worded button where the view puts it, and the rest is the page's own to draw", async () => {
  await acts({ lead: LEAD, more: MORE }, false);
  await press(button("Publish", body()));
  expect(did).toEqual(["publish"]);
  expect(button("Publish", header())).toBeUndefined();
  expect(body().querySelectorAll("button")).toHaveLength(1);
  // One that can't run says why, and a press on it does nothing.
  await acts({ lead: { ...LEAD, disabled: "Nothing has changed" } }, false);
  const off = button("Publish", body());
  expect(off?.getAttribute("aria-disabled")).toBe("true");
  expect(described(off)).toBe("Nothing has changed");
  await press(off);
  expect(did).toEqual(["publish"]);
  await acts({ more: MORE }, false);
  expect(body().querySelector("button")).toBeNull();
});

test("a lead act's sign is the sheet's: on a computer its button is its words alone", async () => {
  await acts({ lead: { label: "Push", icon: "arrowUp", onSelect: noop } }, false);
  expect(button("Push", body())?.querySelector("svg")).toBeNull();
  await acts({ lead: { label: "Push", icon: "arrowUp", onSelect: noop } }, true);
  await press(pill());
  expect(row("Push")?.querySelector("svg")).not.toBeNull();
});

test("on a compact page they are drawn in the pill's sheet alone: the lead, the title's, then the rest, then Matter's", async () => {
  await acts(
    {
      lead: LEAD,
      more: MORE,
      actions: [{ label: "Wrap lines", icon: "wrap", pressed: true, onSelect: pick("wrap") }],
    },
    true,
  );
  expect(body().querySelector("button")).toBeNull();
  await press(pill());
  expect(rows()).toEqual([
    "Publish",
    "Wrap lines",
    "Save draft",
    "Print",
    "Open in",
    "Delete note…",
    "About this quark",
    "Close window",
  ]);
  expect(row("Wrap lines")?.getAttribute("aria-checked")).toBe("true");
  expect(row("Delete note…")?.hasAttribute("data-danger")).toBe(true);
  expect(described(row("Save draft"))).toBe("Nothing has changed");
  await press(row("Save draft"));
  expect(did).toEqual([]);
  expect(menus()).toHaveLength(1);
  await press(row("Publish"));
  expect(did).toEqual(["publish"]);
  expect(menus()).toEqual([]);
});

test("a title action says why it is off, and that it works", async () => {
  await acts(
    {
      actions: [
        {
          label: "Share",
          icon: "share",
          disabled: "Nothing to share yet",
          onSelect: pick("share"),
        },
        { label: "Sync", icon: "reload", busy: true, onSelect: pick("sync") },
      ],
    },
    false,
  );
  const share = button("Share", header());
  expect(share?.getAttribute("aria-disabled")).toBe("true");
  expect(described(share)).toBe("Nothing to share yet");
  const sync = button("Sync", header());
  expect(sync?.getAttribute("aria-busy")).toBe("true");
  for (const each of [share, sync]) await press(each);
  expect(did).toEqual([]);
});

test("work under way: its row says so and a press on it does nothing", async () => {
  await acts({ more: [[{ label: "Print", busy: true, onSelect: pick("print") }]] }, true);
  await press(pill());
  expect(row("Print")?.getAttribute("aria-busy")).toBe("true");
  await press(row("Print"));
  expect(did).toEqual([]);
  expect(menus()).toHaveLength(1);
});

/** A view whose apps are read as their submenu opens. */
let found = () => {};
function Opening() {
  const [apps, setApps] = useState<readonly string[]>();
  found = () => setApps(["Zed", "Files"]);
  return (
    <ViewActions
      more={[
        [
          {
            kind: "submenu",
            label: "Open in",
            onOpen: () => {
              did.push("read");
              setApps(undefined);
            },
            groups: [
              apps
                ? apps.map((app) => ({ label: app, onSelect: pick(app) }))
                : [{ label: "Looking for apps…", disabled: true, onSelect: noop }],
            ],
          },
          { label: "Print", onSelect: pick("print") },
        ],
      ]}
    />
  );
}

test("a submenu hears that it opens, once each time, and is filled as it stands", async () => {
  await draw(<Opening />, true);
  await press(pill());
  expect(did).toEqual([]);
  await press(row("Open in"));
  expect(did).toEqual(["read"]);
  expect(rows()).toContain("Looking for apps…");
  await act(async () => found());
  expect(rows().slice(0, 4)).toEqual(["Open in", "Zed", "Files", "Print"]);
  await press(row("Zed"));
  expect(did).toEqual(["read", "Zed"]);
});

test("in the sheet a submenu unfolds under its row as a layer of Back's: Back folds it, then closes the sheet", async () => {
  await draw(<Opening />, true);
  await press(pill());
  await press(row("Open in"));
  expect(did).toEqual(["read"]);
  expect(row("Open in")?.getAttribute("aria-expanded")).toBe("true");
  // Its rows stand under it, before what follows it.
  expect(rows()).toEqual([
    "Open in",
    "Looking for apps…",
    "Print",
    "About this quark",
    "Close window",
  ]);
  expect(await back()).toBe("closed");
  expect(rows()).not.toContain("Looking for apps…");
  expect(document.activeElement).toBe(row("Open in"));
  // Pressed again it unfolds, read anew, and a third press folds it.
  await press(row("Open in"));
  expect(did).toEqual(["read", "read"]);
  await press(row("Open in"));
  expect(row("Open in")?.getAttribute("aria-expanded")).toBe("false");
  expect(menus()).toHaveLength(1);
  // A row beside an unfolded one runs at its own press, nothing moving under it.
  await press(row("Open in"));
  await act(async () =>
    row("Print")?.dispatchEvent(new MouseEvent("pointermove", { bubbles: true })),
  );
  expect(row("Open in")?.getAttribute("aria-expanded")).toBe("true");
  await press(row("Print"));
  expect(did).toEqual(["read", "read", "read", "print"]);
  expect(await back()).toBe("none");
});

test("the keys move in the sheet as in a menu: into a submenu, round it and back to its row", async () => {
  await acts({ lead: LEAD, more: MORE }, true);
  await act(async () => pill().click());
  expect(rowName(document.activeElement as Element)).toBe("Publish");
  // Past the one that can't run.
  await key("ArrowDown");
  expect(document.activeElement).toBe(row("Print"));
  await key("o");
  expect(document.activeElement).toBe(row("Open in"));
  await key("ArrowRight");
  expect(document.activeElement).toBe(row("Files"));
  await key("ArrowLeft");
  expect(document.activeElement).toBe(row("Open in"));
  await key("ArrowRight");
  await key("Escape");
  expect(document.activeElement).toBe(row("Open in"));
  await key("ArrowRight");
  await key("Enter");
  expect(did).toEqual(["files"]);
  expect(menus()).toEqual([]);
  expect(document.activeElement).toBe(pill());
});

test("a row that goes while the keys are on it leaves them in the sheet, on none", async () => {
  await acts({ lead: LEAD, more: MORE }, true);
  await act(async () => pill().click());
  await key("ArrowDown");
  expect(document.activeElement).toBe(row("Print"));
  await acts({ lead: LEAD }, true);
  // So Enter runs nothing the person didn't choose.
  expect(document.activeElement).toBe(menus()[0]);
  await key("ArrowDown");
  expect(document.activeElement).toBe(row("Publish"));
});

/** A lead act's words, as its work goes. */
const PUSHES: readonly NonNullable<Acts["lead"]>[] = [
  { label: "Push", onSelect: noop },
  { label: "Pushing…", busy: true, detail: "To origin", onSelect: noop },
  { label: "View", disabled: "Nothing to view yet", onSelect: noop },
];

test("a lead act keeps the focus as its words and its reason change", async () => {
  const button = () => body().querySelector(".matter-window-acts button") as HTMLElement;
  await acts({ lead: PUSHES[0] as NonNullable<Acts["lead"]> }, false);
  const pushed = button();
  pushed.focus();
  for (const lead of PUSHES) {
    await acts({ lead }, false);
    expect(button().textContent).toBe(lead.label);
    expect([button() === pushed, document.activeElement === pushed]).toEqual([true, true]);
  }
});

test("a row keeps the focus in the sheet as its words change: the lead's, a title action's, and one of the rest by its id", async () => {
  const given = (said: string): Acts => ({
    lead: { label: `${said} lead`, onSelect: noop },
    actions: [{ label: `${said} title`, icon: "reload", onSelect: noop }],
    more: [[{ id: "run", label: `${said} more`, onSelect: noop }]],
  });
  for (const which of ["lead", "title", "more"]) {
    await acts(given("Run"), true);
    await act(async () => pill().click());
    const focused = row(`Run ${which}`);
    focused?.focus();
    await acts(given("Stop"), true);
    expect(rowName(document.activeElement as Element)).toBe(`Stop ${which}`);
    expect(document.activeElement).toBe(focused);
    await back();
  }
});

test("a title action keeps the focus in the title as its words change", async () => {
  await acts({ actions: [{ label: "Run", icon: "run", onSelect: noop }] }, false);
  button("Run", header())?.focus();
  await acts({ actions: [{ label: "Stop", icon: "stop", onSelect: noop }] }, false);
  expect(document.activeElement).toBe(button("Stop", header()));
});

test("the keys stay on their row as another is drawn before it, and an open submenu as its words change", async () => {
  const print = { label: "Print", onSelect: noop };
  const opens = (label: string) => ({
    kind: "submenu" as const,
    id: "open",
    label,
    groups: [[{ label: "Files", onSelect: noop }]],
  });
  await acts({ more: [[print, opens("Open in")]] }, true);
  await act(async () => pill().click());
  expect(document.activeElement).toBe(row("Print"));
  await acts({ more: [[{ label: "Delete", onSelect: noop }, print, opens("Open in")]] }, true);
  expect(document.activeElement).toBe(row("Print"));
  await press(row("Open in"));
  await acts({ more: [[print, opens("Open with")]] }, true);
  expect(row("Open with")?.getAttribute("aria-expanded")).toBe("true");
  expect(row("Files")).toBeDefined();
});

test("in the sheet a group has a column of signs only where one of its rows has a sign", async () => {
  const signed = (name: string) =>
    row(name)?.querySelector(".matter-action-sign") !== null && row(name) !== undefined;
  await acts(
    { lead: LEAD, actions: [{ label: "Sync", icon: "reload", onSelect: noop }], more: MORE },
    true,
  );
  await press(pill());
  expect(
    ["Publish", "Sync", "Print", "Open in", "Close window"].map((name) => [name, signed(name)]),
  ).toEqual([
    ["Publish", false],
    ["Sync", true],
    ["Print", false],
    ["Open in", false],
    ["Close window", true],
  ]);
  await back();
  // The lead stands apart from what has signs, with nothing more to do too.
  await acts({ lead: LEAD }, true);
  await press(pill());
  expect([signed("Publish"), signed("Close window")]).toEqual([false, true]);
});

test("keys show at a row's end and on the lead's button, and none in the sheet under a finger", async () => {
  await acts({ lead: LEAD }, false);
  expect(button("Publish")?.getAttribute("aria-keyshortcuts")).toBe("Shift+Meta+P");
  await acts({ lead: LEAD }, true);
  await press(pill());
  expect(row("Publish")?.querySelector("kbd")?.textContent).toBe("⇧⌘P");
  await back();
  finger = true;
  await act(async () => root.render(null));
  await acts({ lead: LEAD }, true);
  await press(pill());
  expect(row("Publish")?.querySelector("kbd")).toBeNull();
});

test("the pill's dot: a lead act that says it waits for the person, and one at work steps; being on is no wait", async () => {
  const dot = () => header().querySelector(".window-pill-dot");
  const said = () => pill().getAttribute("aria-description");
  await acts({ lead: { label: "New", onSelect: noop }, more: MORE }, true);
  expect([dot(), said()]).toEqual([null, null]);
  await acts({ lead: { label: "Push", waiting: true, onSelect: noop } }, true);
  expect(dot()?.hasAttribute("data-busy")).toBe(false);
  expect(said()).toBe("Push");
  await acts({ lead: { label: "Pushing…", busy: true, onSelect: noop } }, true);
  expect(dot()?.hasAttribute("data-busy")).toBe(true);
  expect(said()).toBe("Working: Pushing…");
  // Off, it waits for nothing the person can press.
  await acts(
    { lead: { label: "Push", waiting: true, disabled: "Nothing to push", onSelect: noop } },
    true,
  );
  expect([dot(), said()]).toEqual([null, null]);
});

/** A view whose act fails, which it says on its own page. */
const dialog = (
  <ModalBackdrop onClose={noop}>
    <ModalPanel width="medium" aria-label="Committed">
      <button type="button">Done</button>
    </ModalPanel>
  </ModalBackdrop>
);
const underDialog = (
  <>
    <ViewActions
      lead={LEAD}
      actions={[{ label: "Star", icon: "add", onSelect: pick("star") }]}
      more={MORE}
    />
    {dialog}
  </>
);
test("while a dialog of the window's is up, a computer's page is out of reach and its title's acts are not", async () => {
  await draw(underDialog, false);
  expect(button("Publish", body())?.closest("[inert]")).not.toBeNull();
  expect(button("Star", header())?.closest("[inert]")).toBeNull();
  await press(button("Star", header()));
  expect(did).toEqual(["star"]);
});

test("while a dialog of the window's is up, the sheet's rows of the page's acts are off, and Matter's own are not", async () => {
  await draw(underDialog, true);
  await press(pill());
  for (const name of ["Publish", "Save draft", "Star", "Print"]) {
    expect(row(name)?.getAttribute("aria-disabled"), name).toBe("true");
    await press(row(name));
  }
  expect(did).toEqual([]);
  // Why one was off already stays said.
  expect(described(row("Save draft"))).toBe("Nothing has changed");
  expect(row("Close window")?.getAttribute("aria-disabled")).toBeNull();
  // The dialog put away, they are the person's again.
  await press(pill());
  await draw(<ViewActions lead={LEAD} more={MORE} />, true);
  await press(pill());
  await press(row("Publish"));
  expect(did).toEqual(["publish"]);
});

test("a dialog that opens while the sheet is open closes it", async () => {
  await draw(<ViewActions lead={LEAD} />, true);
  await press(pill());
  expect(menus()).toHaveLength(1);
  await draw(
    <>
      <ViewActions lead={LEAD} />
      {dialog}
    </>,
    true,
  );
  expect(menus()).toHaveLength(0);
  expect(document.activeElement?.closest('[role="dialog"]')).not.toBeNull();
});

function Failing() {
  const [problem, setProblem] = useState<{ message: string }>();
  return (
    <>
      <ViewActions
        lead={{ label: "Publish", onSelect: () => setProblem({ message: "The page is locked." }) }}
      />
      <ProblemNotice problem={problem} />
    </>
  );
}

test("an act that fails says so on its page, the sheet closed over it", async () => {
  await draw(<Failing />, true);
  await press(pill());
  await press(row("Publish"));
  expect(menus()).toEqual([]);
  expect(body().textContent).toContain("The page is locked.");
});

test("a touch on a row answers in the hand", async () => {
  const touched: string[] = [];
  const hand: Hand = { touched: (kind) => touched.push(kind), sharing: { kind: "none" } };
  await draw(<ViewActions lead={LEAD} more={MORE} />, true, hand);
  await press(pill());
  const tap = new MouseEvent("click", { bubbles: true, detail: 1 });
  Object.defineProperty(tap, "pointerType", { value: "touch" });
  await act(async () => row("Print")?.dispatchEvent(tap));
  expect(touched).toEqual(["tap"]);
  expect(did).toEqual(["print"]);
});

test("the lists compile signed or plain, never mixed, and a title action always signed", () => {
  const given: Acts[] = [
    { lead: { label: "Push", icon: "arrowUp", waiting: true, onSelect: noop } },
    // @ts-expect-error A title action is a menu's act: no `onClick` spelling.
    { actions: [{ label: "Old", icon: "share", onClick: noop }] },
    // @ts-expect-error A title action is drawn by its sign alone.
    { actions: [{ label: "New", onSelect: noop }] },
    {
      // @ts-expect-error One act.
      lead: [{ label: "Push", onSelect: noop }],
    },
    // @ts-expect-error Only a lead act says it waits.
    { more: [[{ label: "Print", waiting: true, onSelect: noop }]] },
    // @ts-expect-error A sign is a name, not an element.
    { lead: { label: "Push", icon: <svg />, onSelect: noop } },
  ];
  expect(given).toHaveLength(6);
});
