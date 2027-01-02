// @vitest-environment jsdom
// @matter/testing's `testFrame`: a view decorated with a window frame without
// Matter — compact mode, visibility, end panel, actions, commands and Back
// dismissal scoped to the frame's own DOM boundary.
import {
  ConfirmModal,
  SidebarLayout,
  useActionMenu,
  useCompact,
  useInHand,
  useSidebar,
  useWindowInSight,
  WindowActions,
  WindowDock,
} from "@matter/ui";
import { useEscapeLayer } from "@matter/ui/host";
import { act, useRef, useState } from "react";
import { beforeEach, expect, test } from "vitest";
import { defineCommands } from "../src/sdk/quark-commands.ts";
import { useCommand } from "../src/sdk/window/hooks.ts";
import { testFrame, testPeers, testWindowPort } from "../src/testing/index.ts";
import { container, root, rootPerTest } from "./page-root.ts";

const commands = defineCommands({
  publish: { title: "Publish", keys: ["Mod+P"] },
});

let did: string[];
beforeEach(() => {
  did = [];
});
rootPerTest();

function Notes() {
  const [asking, setAsking] = useState(false);
  const menu = useActionMenu();
  return (
    <SidebarLayout
      sidebar={<WindowDock label="List">Find</WindowDock>}
      endPanel={<WindowDock label="Details">Keys</WindowDock>}
      endPanelLabel="Details"
    >
      <WindowActions
        actions={[{ label: "Share", icon: "share", onSelect: () => did.push("share") }]}
        lead={{ label: "Publish", waiting: true, onSelect: () => did.push("publish") }}
        more={[[{ label: "Print", disabled: "No printer", onSelect: () => {} }]]}
      />
      <WindowDock
        label="Page"
        lead={{ label: "Delete", waiting: true, onSelect: () => setAsking(true) }}
      />
      <p {...menu.target}>{useCompact() ? "compact" : "wide"}</p>
      {asking && (
        <ConfirmModal
          title="Delete it?"
          body="It goes."
          confirmLabel="Delete"
          onConfirm={() => {}}
          onCancel={() => setAsking(false)}
        />
      )}
    </SidebarLayout>
  );
}
const docks = () =>
  [...container.querySelectorAll(".matter-dock-foot > section")].map((each) =>
    each.getAttribute("aria-label"),
  );

test("a compact frame has a foot on every side, and what its window would show of the view's actions", async () => {
  const frame = testFrame({ compact: true });
  const peers = testPeers([{ name: "mac", port: testWindowPort() }]);
  const win = peers.window(<Notes />);
  await act(async () => root.render(frame.wrap(win.element)));
  expect(container.querySelector("p")?.textContent).toBe("compact");
  expect(docks()).toEqual(["List", "Page", "Details"]);
  const acts = frame.actions();
  expect(acts.actions.map(({ label }) => label)).toEqual(["Share"]);
  expect(acts.lead).toMatchObject({ label: "Publish", waiting: true });
  expect(acts.more[0]?.[0]).toMatchObject({ label: "Print", disabled: "No printer" });
  expect(acts.dock).toMatchObject({ label: "Delete", waiting: true });
  // Its dialogs have a place, over its body.
  await act(async () =>
    container.querySelector<HTMLElement>('section[aria-label="Page"] button')?.click(),
  );
  expect(container.querySelector('[role="dialog"], [role="alertdialog"]')).not.toBeNull();
  expect(container.querySelector('section[aria-label="Page"]')?.closest("[inert]")).not.toBeNull();
});

test("a frame in the hand draws a phone's pages: the list first, a pick over it, and the ways back", async () => {
  const frame = testFrame({ hand: true });
  const Says = () => <p>{useInHand() ? "in the hand" : "at a desk"}</p>;
  function Rows() {
    const { picked, showEndPanel, showList } = useSidebar();
    return (
      <>
        <WindowActions more={[[{ label: "New", onSelect: () => {} }]]} />
        <button type="button" onClick={picked}>
          Pick
        </button>
        <button type="button" onClick={showEndPanel}>
          Details
        </button>
        <button type="button" onClick={showList}>
          Gone
        </button>
      </>
    );
  }
  await act(async () =>
    root.render(
      frame.wrap(
        <SidebarLayout sidebar={<Rows />} endPanel={<p>Its details</p>} endPanelLabel="Details">
          <WindowActions actions={[{ label: "Share", icon: "share", onSelect: () => {} }]} />
          <Says />
        </SidebarLayout>,
      ),
    ),
  );
  /** The one page in reach. */
  const shown = () =>
    ["sidebar", "sidebar-main", "end-panel"].filter(
      (page) => !container.querySelector(`.matter-${page}`)?.hasAttribute("inert"),
    );
  const press = (name: string) =>
    act(async () =>
      [...container.querySelectorAll("button")].find((each) => each.textContent === name)?.click(),
    );
  expect(document.documentElement.hasAttribute("data-hand")).toBe(true);
  expect(container.textContent).toContain("in the hand");
  expect(shown()).toEqual(["sidebar"]);
  // Each page's acts are its own.
  expect(frame.actions().actions).toEqual([]);
  expect(frame.actions().more[0]?.[0]).toMatchObject({ label: "New" });
  await press("Pick");
  expect(shown()).toEqual(["sidebar-main"]);
  expect(frame.actions().actions.map(({ label }) => label)).toEqual(["Share"]);
  expect(frame.actions().more).toEqual([]);
  await press("Details");
  expect(shown()).toEqual(["end-panel"]);
  await act(async () => void expect(frame.back()).toBe("closed"));
  expect(shown()).toEqual(["sidebar-main"]);
  await press("Gone");
  expect(shown()).toEqual(["sidebar"]);
  expect(frame.back()).toBe("none");
  await act(async () => root.render(null));
  expect(document.documentElement.hasAttribute("data-hand")).toBe(false);
});

test("setCompact switches between wide and compact while keeping state", async () => {
  const frame = testFrame();
  await act(async () => root.render(frame.wrap(<Notes />)));
  expect(container.querySelector("p")?.textContent).toBe("wide");
  expect(docks()).toEqual([]);
  expect(frame.actions().dock).toBeUndefined();
  const drawn = container.querySelector("p");
  await act(async () => frame.setCompact(true));
  expect(container.querySelector("p")).toBe(drawn);
  expect(docks()).toEqual(["List", "Page", "Details"]);
  await act(async () => frame.setCompact(false));
  expect(docks()).toEqual([]);
});

test("a window's command runs via its typed ref, and the view gone, nothing is left of it", async () => {
  const frame = testFrame({ compact: true });
  function Commands() {
    useCommand(commands.publish, () => did.push("publish"));
    return null;
  }
  await act(async () =>
    root.render(
      frame.wrap(
        <>
          <Commands />
          <Notes />
        </>,
      ),
    ),
  );
  await act(async () => frame.runCommand(commands.publish));
  expect(did).toEqual(["publish"]);
  await act(async () => root.render(frame.wrap(null)));
  frame.runCommand(commands.publish);
  expect(did).toEqual(["publish"]);
  expect(frame.actions()).toEqual({ actions: [], lead: undefined, more: [], dock: undefined });
});

test("inSight starts as given and setInSight() toggles visibility without unmounting", async () => {
  const frame = testFrame({ inSight: false });
  function Visibility() {
    const [count, setCount] = useState(0);
    return (
      <button type="button" onClick={() => setCount((n) => n + 1)}>
        {useWindowInSight() ? "seen" : "hidden"}:{count}
      </button>
    );
  }
  await act(async () => root.render(frame.wrap(<Visibility />)));
  expect(container.querySelector("button")?.textContent).toBe("hidden:0");
  await act(async () => container.querySelector("button")?.click());
  expect(container.querySelector("button")?.textContent).toBe("hidden:1");
  await act(async () => frame.setInSight(true));
  expect(container.querySelector("button")?.textContent).toBe("seen:1");
  await act(async () => frame.setInSight(false));
  expect(container.querySelector("button")?.textContent).toBe("hidden:1");
});

test("back() dismisses only layers inside the frame's own DOM boundary", async () => {
  const frameA = testFrame();
  const frameB = testFrame();
  function Drawer({ label }: { label: string }) {
    const [open, setOpen] = useState(true);
    const ref = useRef<HTMLParagraphElement>(null);
    useEscapeLayer(
      () => setOpen(false),
      open,
      () => ref.current,
    );
    return (
      <p ref={ref} data-drawer={label}>
        {open ? "open" : "closed"}
      </p>
    );
  }
  await act(async () =>
    root.render(
      <>
        {frameA.wrap(<Drawer label="a" />)}
        {frameB.wrap(<Drawer label="b" />)}
      </>,
    ),
  );
  let outcome = "";
  await act(async () => {
    outcome = frameA.back();
  });
  expect(outcome).toBe("closed");
  expect(container.querySelector('[data-drawer="a"]')?.textContent).toBe("closed");
  expect(container.querySelector('[data-drawer="b"]')?.textContent).toBe("open");
  expect(frameA.back()).toBe("none");
  await act(async () => {
    outcome = frameB.back();
  });
  expect(outcome).toBe("closed");
  expect(container.querySelector('[data-drawer="b"]')?.textContent).toBe("closed");
});
