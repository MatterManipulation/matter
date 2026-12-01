// @vitest-environment jsdom
// The kit's menu of actions (`src/ui/action-menu.tsx`): how it opens, what
// the keys do in it, and where the focus goes as it closes.
import { ActionMenu, type MenuGroups, useActionMenu } from "@matter/ui";
import { type WindowFrame, WindowFrameContext } from "@matter/ui/host";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let root: Root;
let container: HTMLDivElement;
const chosen: string[] = [];
const pick = (name: string) => () => chosen.push(name);

const GROUPS: MenuGroups = [
  [
    { label: "Pin", icon: "pin", onSelect: pick("Pin") },
    {
      kind: "submenu",
      label: "Snooze",
      icon: "clock",
      groups: [
        [
          { label: "For an hour", onSelect: pick("For an hour") },
          { label: "Until tomorrow", onSelect: pick("Until tomorrow") },
        ],
      ],
    },
    {
      label: "Settle",
      icon: "check",
      disabled: "Its agent is working: stop it first",
      onSelect: pick("Settle"),
    },
  ],
  [],
  [
    { label: "Rename…", icon: "pencil", onSelect: pick("Rename…") },
    { label: "Generate name", icon: "naming", onSelect: pick("Generate name") },
  ],
  [{ label: "Delete…", icon: "delete", danger: true, onSelect: pick("Delete…") }],
];

function Thing() {
  const menu = useActionMenu();
  return (
    <>
      <button type="button">Before</button>
      <div {...menu.target} data-thing="">
        <button type="button">Launch</button>
        <input aria-label="Title" />
        <button type="button" aria-label="More for Launch" {...menu.button}>
          …
        </button>
        {/* Drawn from inside the thing, as a row draws it. */}
        <ActionMenu menu={menu} label="More for Launch" groups={GROUPS} />
      </div>
    </>
  );
}

beforeEach(async () => {
  chosen.length = 0;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<Thing />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const byText = (text: string) =>
  [...document.querySelectorAll<HTMLElement>("button")].find(
    (each) => each.textContent === text || each.getAttribute("aria-label") === text,
  );
const thing = () => container.querySelector<HTMLElement>("[data-thing]");
const menus = () => [...document.querySelectorAll<HTMLElement>('[role="menu"]')];
const row = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menu"] [role^="menuitem"]')].find(
    (each) => each.querySelector(".matter-action-label")?.textContent === name,
  );
const focusedName = () =>
  document.activeElement?.querySelector(".matter-action-label")?.textContent ??
  document.activeElement?.getAttribute("aria-label") ??
  document.activeElement?.textContent;
const key = (name: string, init: KeyboardEventInit = {}) =>
  act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }),
    );
  });
const rightClick = async (target: Element, x = 40, y = 30) => {
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    button: 2,
    clientX: x,
    clientY: y,
  });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event;
};

test("a right click on the thing opens its menu, with no row lit until the pointer or keys move", async () => {
  byText("Launch")?.focus();
  const event = await rightClick(byText("Launch") as HTMLElement);
  expect(event.defaultPrevented).toBe(true);
  expect(menus().map((menu) => menu.getAttribute("aria-label"))).toEqual(["More for Launch"]);
  expect(document.activeElement).toBe(menus()[0]);
  await key("ArrowDown");
  expect(focusedName()).toBe("Pin");
});

test("a right click in a text field in the thing keeps the field's own", async () => {
  const event = await rightClick(container.querySelector("input") as HTMLElement);
  expect(event.defaultPrevented).toBe(false);
  expect(menus()).toEqual([]);
});

test("Shift+F10 and the Menu key on the focused thing open it on its first action", async () => {
  byText("Launch")?.focus();
  await key("F10", { shiftKey: true });
  expect(focusedName()).toBe("Pin");
  await key("Escape");
  expect(menus()).toEqual([]);
  expect(focusedName()).toBe("Launch");
  await key("ContextMenu");
  expect(focusedName()).toBe("Pin");
});

test("its button opens it, by the keys on its first action, and a second press closes it", async () => {
  const more = byText("More for Launch") as HTMLButtonElement;
  more.focus();
  await act(async () => more.click());
  expect(more.getAttribute("aria-expanded")).toBe("true");
  expect(focusedName()).toBe("Pin");
  await act(async () => {
    more.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    more.click();
  });
  expect(menus()).toEqual([]);
  expect(more.getAttribute("aria-expanded")).toBe("false");
  // Pressed with the pointer, nothing is lit.
  await act(async () => {
    more.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });
  expect(document.activeElement).toBe(menus()[0]);
});

test("the keys move round its actions, past one that can't be chosen, and by first letters", async () => {
  byText("Launch")?.focus();
  await key("ContextMenu");
  const visited: unknown[] = [];
  for (const name of ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown"]) {
    await key(name);
    visited.push(focusedName());
  }
  expect(visited).toEqual(["Snooze", "Rename…", "Generate name", "Delete…", "Pin"]);
  await key("ArrowUp");
  expect(focusedName()).toBe("Delete…");
  await key("Home");
  expect(focusedName()).toBe("Pin");
  await key("End");
  expect(focusedName()).toBe("Delete…");
  await key("g");
  expect(focusedName()).toBe("Generate name");
});

test("Enter chooses an action once, after the menu closed with the focus back", async () => {
  byText("Launch")?.focus();
  await key("ContextMenu");
  await key("r");
  await key("Enter");
  expect(chosen).toEqual(["Rename…"]);
  expect(menus()).toEqual([]);
  expect(focusedName()).toBe("Launch");
});

test("an action that can't be chosen says why and does nothing", async () => {
  await rightClick(byText("Launch") as HTMLElement);
  const settle = row("Settle");
  expect(settle?.getAttribute("aria-disabled")).toBe("true");
  expect(settle?.textContent).toContain("Its agent is working: stop it first");
  await act(async () => settle?.click());
  expect(chosen).toEqual([]);
  expect(menus()).toHaveLength(1);
});

test("→ opens a submenu on its first choice, ← goes back to its row, Escape closes them all", async () => {
  byText("Launch")?.focus();
  await key("ContextMenu");
  await key("ArrowDown");
  await key("ArrowRight");
  expect(menus().map((menu) => menu.getAttribute("aria-label"))).toEqual([
    "More for Launch",
    "Snooze",
  ]);
  expect(row("Snooze")?.getAttribute("aria-expanded")).toBe("true");
  expect(focusedName()).toBe("For an hour");
  await key("ArrowDown");
  expect(focusedName()).toBe("Until tomorrow");
  await key("ArrowLeft");
  expect(menus()).toHaveLength(1);
  expect(focusedName()).toBe("Snooze");
  await key("Enter");
  expect(focusedName()).toBe("For an hour");
  await key("Escape");
  expect(menus()).toEqual([]);
  expect(focusedName()).toBe("Launch");
});

test("a submenu's choice runs and closes everything", async () => {
  byText("Launch")?.focus();
  await key("ContextMenu");
  await key("ArrowDown");
  await key("ArrowRight");
  await key("u");
  await key(" ");
  expect(chosen).toEqual(["Until tomorrow"]);
  expect(menus()).toEqual([]);
});

test("Tab closes it with the focus back, a press elsewhere closes it where the press was", async () => {
  byText("Launch")?.focus();
  await key("ContextMenu");
  await key("Tab");
  expect(menus()).toEqual([]);
  expect(focusedName()).toBe("Launch");
  await key("ContextMenu");
  await act(async () => {
    byText("Before")?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  });
  expect(menus()).toEqual([]);
  expect(focusedName()).not.toBe("Launch");
});

test("the window losing the focus closes it", async () => {
  await rightClick(thing() as HTMLElement);
  await act(async () => {
    window.dispatchEvent(new Event("blur"));
  });
  expect(menus()).toEqual([]);
});

test("groups are drawn with one hairline between each two, and an empty one draws nothing", async () => {
  await rightClick(thing() as HTMLElement);
  const [menu] = menus();
  expect(menu?.querySelectorAll('[role="group"]')).toHaveLength(3);
  expect(menu?.querySelectorAll(".matter-action-rule")).toHaveLength(2);
  expect(row("Delete…")?.closest('[role="group"]')?.firstElementChild?.className).toBe(
    "matter-action-rule",
  );
});

test("a menu's actions are all signed or none: a mixed menu doesn't compile", () => {
  const plain: MenuGroups = [[{ label: "Open", onSelect: () => {} }]];
  const signed: MenuGroups = [[{ label: "Open", icon: "folder", onSelect: () => {} }]];
  const mixed: MenuGroups = [
    // @ts-expect-error One signed and one not, in one group.
    [
      { label: "Open", icon: "folder", onSelect: () => {} },
      { label: "Close", onSelect: () => {} },
    ],
  ];
  // @ts-expect-error One signed group and one not.
  const apart: MenuGroups = [
    [{ label: "Open", icon: "folder", onSelect: () => {} }],
    [{ label: "Close", onSelect: () => {} }],
  ];
  // A choice has its check where a sign goes, in either.
  const choices: MenuGroups = [
    [{ label: "Open", icon: "folder", onSelect: () => {} }],
    [{ kind: "choice", label: "Main", checked: true, onSelect: () => {} }],
  ];
  expect([plain, signed, mixed, apart, choices]).toHaveLength(5);
});

test("opened by the keys before its actions arrive, it lights the first once they do", async () => {
  let arrive: () => void = () => {};
  function Later() {
    const menu = useActionMenu();
    const [ready, setReady] = useState(false);
    arrive = () => setReady(true);
    return (
      <>
        <button type="button" aria-label="Open in" {...menu.button} />
        <ActionMenu
          menu={menu}
          label="Open in"
          groups={[
            ready
              ? [
                  { label: "Zed", onSelect: () => {} },
                  { label: "Files", onSelect: () => {} },
                ]
              : [{ label: "Looking for apps…", disabled: true, onSelect: () => {} }],
          ]}
        />
      </>
    );
  }
  await act(async () => root.render(<Later />));
  const open = byText("Open in") as HTMLButtonElement;
  open.focus();
  await act(async () => open.click());
  expect(document.activeElement).toBe(menus()[0]);
  await act(async () => arrive());
  expect(focusedName()).toBe("Zed");
});

test("opened by the keys, a menu of choices lights the checked one", async () => {
  function Choices() {
    const menu = useActionMenu();
    return (
      <>
        <button type="button" aria-label="Repository" {...menu.button} />
        <ActionMenu
          menu={menu}
          label="Repository"
          groups={[
            [
              { kind: "choice", label: "web", checked: false, onSelect: () => {} },
              { kind: "choice", label: "api", checked: true, onSelect: () => {} },
            ],
          ]}
        />
      </>
    );
  }
  await act(async () => root.render(<Choices />));
  const open = byText("Repository") as HTMLButtonElement;
  await act(async () => open.click());
  expect(focusedName()).toBe("api");
  expect(row("api")?.getAttribute("aria-checked")).toBe("true");
});

test("an action's keys are its window command's, as the person bound them", async () => {
  const frame = {
    keysOf: (key: string) =>
      key === "pinThread" ? { label: "⇧⌘P", keys: "Shift+Meta+P" } : undefined,
  } as unknown as WindowFrame;
  function Keyed() {
    const menu = useActionMenu();
    return (
      <WindowFrameContext.Provider value={frame}>
        <button type="button" aria-label="More" {...menu.button} />
        <ActionMenu
          menu={menu}
          label="More"
          groups={[
            [
              { label: "Pin", onSelect: () => {}, keys: { key: "pinThread", window: true } },
              { label: "Rename…", onSelect: () => {}, keys: { key: "rename", window: true } },
            ],
          ]}
        />
      </WindowFrameContext.Provider>
    );
  }
  await act(async () => root.render(<Keyed />));
  await act(async () => (byText("More") as HTMLButtonElement).click());
  expect(row("Pin")?.querySelector("kbd")?.textContent).toBe("⇧⌘P");
  expect(row("Rename…")?.querySelector("kbd")).toBeNull();
});

test("a right click or Shift+F10 in the open menu doesn't open the thing's menu again", async () => {
  byText("Launch")?.focus();
  await key("ContextMenu");
  await key("ArrowDown");
  const lit = focusedName();
  await key("F10", { shiftKey: true });
  expect(focusedName()).toBe(lit);
  const event = await rightClick(row("Pin") as HTMLElement);
  expect(event.defaultPrevented).toBe(true);
  expect(menus()).toHaveLength(1);
  expect(focusedName()).toBe(lit);
  // Still the menu the thing opened: closing, the focus goes back to the thing.
  await key("Escape");
  expect(focusedName()).toBe("Launch");
});

test("an open submenu stays its own when another is drawn before it", async () => {
  let insert: () => void = () => {};
  function Growing() {
    const menu = useActionMenu();
    const [before, setBefore] = useState(false);
    insert = () => setBefore(true);
    const later: MenuGroups[number] = [{ label: "Original choice", onSelect: () => {} }];
    return (
      <>
        <button type="button" aria-label="More" {...menu.button} />
        <ActionMenu
          menu={menu}
          label="More"
          groups={[
            [
              ...(before
                ? [
                    {
                      kind: "submenu" as const,
                      label: "Inserted",
                      groups: [[{ label: "Inserted choice", onSelect: () => {} }]],
                    },
                  ]
                : []),
              { kind: "submenu", label: "Original", groups: [later] },
            ],
          ]}
        />
      </>
    );
  }
  await act(async () => root.render(<Growing />));
  await act(async () => (byText("More") as HTMLButtonElement).click());
  await key("ArrowRight");
  expect(menus().map((menu) => menu.getAttribute("aria-label"))).toEqual(["More", "Original"]);
  await act(async () => insert());
  expect(menus().map((menu) => menu.getAttribute("aria-label"))).toEqual(["More", "Original"]);
  expect(row("Original choice")).toBeDefined();
  expect(row("Original")?.getAttribute("aria-expanded")).toBe("true");
  expect(row("Inserted")?.getAttribute("aria-expanded")).toBe("false");
});
