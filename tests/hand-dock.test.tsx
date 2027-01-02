// @vitest-environment jsdom
// A page's dock in the hand: its field and its act, each a part of the bar
// beside the mark; and what it does as the page around it changes.
import { SearchField, WindowDock, type WindowLead } from "@matter/ui";
import { DockSide, type WindowFrame, WindowFrameContext } from "@matter/ui/host";
import { act, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { buttonIn, press } from "./page-controls.ts";
import { container, root, rootPerTest } from "./page-root.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, "elementsFromPoint");
});
rootPerTest();

const FRAME = { active: true, inSight: true, compact: true } as unknown as WindowFrame;
/** `children` on a compact page, in the hand unless `hand` is false. */
const draw = (children: ReactNode, hand = true) =>
  act(async () =>
    root.render(
      <WindowFrameContext value={{ ...FRAME, hand }}>
        <DockSide compact>{children}</DockSide>
      </WindowFrameContext>,
    ),
  );
const add: WindowLead = { label: "New thread", icon: "add", onSelect: () => {} };
const search = <SearchField label="Search threads" value="" onValue={() => {}} />;
const foot = () => container.querySelector(".matter-dock-foot");
const field = () => container.querySelector(".matter-dock-field");

test("a field and an act: the field, then the act by its icon, filled", async () => {
  await draw(
    <WindowDock label="Threads" lead={add}>
      {search}
    </WindowDock>,
  );
  expect(field()?.querySelector("input")).not.toBeNull();
  const lead = buttonIn(container, "New thread");
  expect(lead?.textContent).toBe("");
  expect(lead?.getAttribute("data-variant")).toBe("primary");
  expect(field()?.contains(lead)).toBe(false);
});

test("an act alone is in words", async () => {
  await draw(<WindowDock label="Changes" lead={{ ...add, label: "Commit and push" }} />);
  expect(field()).toBeNull();
  expect(buttonIn(container, "Commit and push")?.textContent).toBe("Commit and push");
});

test("a field alone has no act, and a page with neither keeps the bar's room", async () => {
  await draw(<WindowDock label="Threads">{search}</WindowDock>);
  expect(container.querySelector(".matter-dock-lead")).toBeNull();
  await draw(null);
  expect(foot()?.childElementCount).toBe(0);
});

test("a quiet act and one that is off aren't filled; the one off says why at a press", async () => {
  await draw(<WindowDock label="Computers" lead={{ ...add, quiet: true }} />);
  expect(buttonIn(container, "New thread")?.hasAttribute("data-variant")).toBe(false);
  await draw(
    <WindowDock label="Changes" lead={{ ...add, disabled: "Nothing to commit" }}>
      {search}
    </WindowDock>,
  );
  const lead = buttonIn(container, "New thread");
  expect(lead?.hasAttribute("data-variant")).toBe(false);
  expect(container.querySelector('[role="status"]')).toBeNull();
  await press(lead);
  expect(container.querySelector('[role="status"]')?.textContent).toBe("Nothing to commit");
});

test("out of the hand the dock is one pill, an act with an icon drawn by it, quiet or not", async () => {
  await draw(<WindowDock label="Threads" lead={{ ...add, quiet: true }} />, false);
  expect(field()).toBeNull();
  const lead = buttonIn(container, "New thread");
  expect(lead?.textContent).toBe("");
  expect(lead?.getAttribute("data-variant")).toBe("primary");
});

test("what arrives inside the page over the dock isn't measured; a page that changes is", async () => {
  const at = vi.fn((): Element[] => [container.querySelector("[data-list] p") ?? container]);
  Object.assign(document, { elementsFromPoint: at });
  // Drawn, as nothing is in jsdom.
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(72);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const frame = () =>
    act(async () => new Promise((done) => requestAnimationFrame(() => done(undefined))));
  const page = (words: readonly string[], key = "one") => (
    <>
      <div key={key} data-list="" style={{ overflowY: "auto" }}>
        <p>First</p>
        {words.map((each) => (
          <span key={each}>{each}</span>
        ))}
      </div>
      <WindowDock label="Threads">{search}</WindowDock>
    </>
  );
  await draw(page([]));
  await frame();
  const list = () => container.querySelector<HTMLElement>("[data-list]");
  expect(list()?.dataset.overDock).toBe("");
  at.mockClear();
  await draw(page(["an", "answer", "streams"]));
  await frame();
  expect(at).not.toHaveBeenCalled();
  await draw(page([], "another"));
  await frame();
  expect(at).toHaveBeenCalled();
  expect(list()?.dataset.overDock).toBe("");
});
