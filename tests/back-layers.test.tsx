// @vitest-environment jsdom
import { ModalBackdrop, ModalPanel, SearchField, SidebarLayout } from "@matter/ui";
import { dismissTop, windowList } from "@matter/ui/host";
import { act, type ReactNode, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ShownWindow, type WindowActions, WindowContents } from "../src/renderer/ShownWindow.tsx";
import { windowFrame } from "../src/renderer/WindowFrame.tsx";
import { FindBar } from "../src/ui/conversation/FindBar.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  // A phone's width, where a window's sidebar is a drawer over it.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly heard: ResizeObserverCallback) {}
      observe(target: Element) {
        const size = { inlineSize: 360, blockSize: 700 };
        this.heard(
          [{ target, borderBoxSize: [size], contentRect: { width: 360 } } as never],
          this as never,
        );
      }
      unobserve() {}
      disconnect() {}
    },
  );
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
const actions: WindowActions = {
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

/** One window as the page draws it, `children` in it. */
const draw = (children: ReactNode) =>
  act(async () =>
    root.render(
      <WindowContents.Provider value={() => children}>
        <ShownWindow
          compact
          keys={{}}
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
          quark={undefined}
          actions={actions}
        />
      </WindowContents.Provider>,
    ),
  );
const frame = () => windowFrame("quark:notes") ?? null;

const layout = () => container.querySelector(".matter-sidebar-layout");
const shown = () => layout()?.hasAttribute("data-start-overlay");
const dismissed = async () => {
  let top: string | undefined;
  await act(async () => {
    top = dismissTop(frame());
  });
  return top;
};

test("a compact window's list is its root for Back: shown from the page, then left as it is; Escape puts it away", async () => {
  await draw(
    <SidebarLayout sidebar={<nav aria-label="Notes list">Groceries</nav>}>
      <p>A note</p>
    </SidebarLayout>,
  );
  expect(shown()).toBe(false);
  expect(windowList(frame())?.shown).toBe(false);
  expect(await dismissed()).toBe("none");
  await act(async () => windowList(frame())?.show());
  expect(shown()).toBe(true);
  expect(windowList(frame())?.shown).toBe(true);
  expect(await dismissed()).toBe("none");
  expect(shown()).toBe(true);
  await act(async () => {
    container
      .querySelector(".matter-sidebar")
      ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(shown()).toBe(false);
  // Another window's list is none of this one's, and a window with no list has none.
  expect(windowList(document.createElement("div"))).toBeUndefined();
  expect(windowList(null)).toBeUndefined();
  await draw(<p>A note</p>);
  expect(windowList(frame())).toBeUndefined();
});

test("a window with a rail has its list in sight, and none to go back to", async () => {
  await draw(
    <SidebarLayout sidebar={<p>Groceries</p>} rail={<p>G</p>}>
      <p>A note</p>
    </SidebarLayout>,
  );
  expect(windowList(frame())).toBeUndefined();
});

function Searched() {
  const [words, setWords] = useState("nile");
  return (
    <SidebarLayout sidebar={<SearchField label="Find notes" value={words} onValue={setWords} />}>
      <p>A note</p>
    </SidebarLayout>
  );
}

test("Back empties the list's search first, and never one out of reach under the page", async () => {
  await draw(<Searched />);
  const words = () =>
    container.querySelector<HTMLInputElement>('input[aria-label="Find notes"]')?.value;
  // Put away, its search isn't what Back meets.
  expect(await dismissed()).toBe("none");
  expect(words()).toBe("nile");
  await act(async () => windowList(frame())?.show());
  expect(await dismissed()).toBe("closed");
  expect([words(), shown()]).toEqual(["", true]);
  expect(await dismissed()).toBe("none");
});

function Find() {
  const area = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(true);
  return (
    <div ref={area}>
      {open && (
        <FindBar
          asked={1}
          rows={[]}
          shown="showAll"
          quarkTools={undefined}
          waiting={new Set()}
          onSelect={noop}
          within={area}
          onReveal={noop}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

test("Find in the conversation is on top for Back, and closes", async () => {
  await draw(<Find />);
  const field = () => container.querySelector('input[aria-label="Find in conversation"]');
  expect(field()).not.toBeNull();
  let dismissed: string | undefined;
  await act(async () => {
    dismissed = dismissTop(frame());
  });
  expect(dismissed).toBe("closed");
  expect(field()).toBeNull();
});

function BusySheet() {
  const [open, setOpen] = useState(true);
  return open ? (
    <ModalBackdrop onClose={() => setOpen(false)} dismissible={false}>
      <ModalPanel as="div" width="narrow" aria-label="Saving">
        Saving…
      </ModalPanel>
    </ModalBackdrop>
  ) : null;
}

test("a sheet at work holds: Back is taken and nothing closes, nor does Escape close it", async () => {
  await draw(<BusySheet />);
  const sheet = () => document.querySelector('[role="dialog"][aria-modal="true"]');
  expect(sheet()).not.toBeNull();
  let dismissed: string | undefined;
  await act(async () => {
    dismissed = dismissTop(frame());
  });
  expect(dismissed).toBe("held");
  await act(async () => {
    sheet()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(sheet()).not.toBeNull();
});
