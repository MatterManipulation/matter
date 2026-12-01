// A window whose view says its acts once, and the starter's, drawn in Matter's
// frame on a computer, in a narrow pane and on a compact page.
import { ProblemNotice, WindowActions } from "@matter/ui";
import { type ReactNode, Suspense, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  type WindowActions as FrameActions,
  ShownWindow,
  WindowContents,
} from "../../../src/renderer/ShownWindow.tsx";
import { testClient } from "../../../src/testing/test-client.ts";
import { testWindowPort } from "../../../src/testing/window-port.ts";
import { List } from "../../../templates/quark/src/service.ts";
import starter from "../../../templates/quark/ui/index.tsx";
import { drawn } from "../shared-parts/drawn.ts";
import "../../../src/renderer/index.css";

const noop = () => {};
const frameActs: FrameActions = {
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

/** Each state an act has: off with why, at work, filled as it opens, danger,
 * keys, and one that fails on its page. */
function Notes({ waits }: { waits: boolean }) {
  const [apps, setApps] = useState<readonly string[]>();
  const [problem, setProblem] = useState<{ message: string }>();
  return (
    <div style={{ padding: 12 }}>
      <WindowActions
        actions={[
          { label: "Share", icon: "share", disabled: "Nothing to share yet", onSelect: noop },
          { label: "Sync", icon: "reload", busy: true, onSelect: noop },
        ]}
        lead={
          waits
            ? {
                label: "Publish",
                waiting: true,
                keys: { key: "publish", window: true },
                onSelect: () => setProblem({ message: "The page is locked." }),
              }
            : { label: "Publish", disabled: "Nothing to publish", onSelect: noop }
        }
        more={[
          [
            {
              label: "Save draft",
              icon: "check",
              disabled: "Nothing has changed since the last one you saved",
              onSelect: noop,
            },
            {
              kind: "submenu",
              label: "Open in",
              icon: "ownWindow",
              onOpen: () => void setTimeout(() => setApps(["Zed", "Files", "Terminal"]), 50),
              groups: [
                apps?.map((label) => ({ label, onSelect: noop })) ?? [
                  { label: "Looking for apps…", disabled: true, onSelect: noop },
                ],
              ],
            },
            { label: "Print", icon: "file", busy: true, onSelect: noop },
            { label: "Wrap lines", icon: "wrap", pressed: true, onSelect: noop },
          ],
          [{ label: "Delete note…", icon: "delete", danger: true, onSelect: noop }],
        ]}
      />
      <ProblemNotice problem={problem} />
    </div>
  );
}

function Starter() {
  const [run] = useState(() => {
    const port = testWindowPort();
    const at = "2026-01-01T00:00:00.000Z";
    port.set(List.state, {
      items: [
        { id: "one", title: "Water the plants", done: true, at },
        { id: "two", title: "Call the bank", done: false, at },
      ],
    });
    return port;
  });
  const View = starter.View;
  return run.window(<Suspense>{View && <View client={testClient()} />}</Suspense>).element;
}

let root: Root | undefined;
let host: HTMLElement | undefined;
interface Scene {
  readonly view: "notes" | "starter";
  readonly width: number;
  readonly compact: boolean;
  readonly waits?: boolean;
}

async function scene({ view, width, compact, waits = true }: Scene) {
  root?.unmount();
  host?.remove();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const contents: ReactNode = view === "notes" ? <Notes waits={waits} /> : <Starter />;
  root.render(
    <div className="app-root" data-compact={compact || undefined}>
      <main className="matter-stage">
        <div className="matter-workspace">
          <WindowContents.Provider value={() => contents}>
            <ShownWindow
              compact={compact}
              keys={{ publish: { label: "⇧⌘P", keys: "Shift+Meta+P" } }}
              id="quark:notes"
              title="Notes"
              tabs={["quark:notes"]}
              titles={{ "quark:notes": { quark: "Notes", place: "Groceries" } }}
              active
              inSight
              band={100}
              tiled
              zoomed={false}
              hidden={false}
              flashing={false}
              geometry={{ x: 0, y: 0, width, height: innerHeight }}
              sidebarCollapsed={false}
              sidebarWidth={undefined}
              endPanelCollapsed={false}
              endPanelWidth={undefined}
              back={undefined}
              quark="notes"
              actions={frameActs}
            />
          </WindowContents.Provider>
        </div>
      </main>
    </div>,
  );
  await drawn(() => host?.querySelector("header button") ?? undefined);
  await drawn(() => (document.fonts.status === "loaded" ? true : undefined));
}

const box = (element: Element | null | undefined) => {
  if (!element) return null;
  const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
  return { left, right, top, bottom, width, height };
};
const hit = (element: Element) => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
};
const named = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("button")].find(
    (each) =>
      (each.getAttribute("aria-label") ??
        each.querySelector(".matter-action-label")?.textContent) === name,
  );

Object.assign(window, {
  scene,
  press: async (name: string) => {
    await drawn(() => named(name));
    named(name)?.click();
    // Drawn, and unfolded: an opening menu is clipped, and takes no press.
    for (let frames = 0; frames < 2; frames++)
      await new Promise<void>((done) => requestAnimationFrame(() => done()));
    await Promise.all(
      [...document.querySelectorAll('[role="menu"]')].flatMap((menu) =>
        menu.getAnimations().map(({ finished }) => finished),
      ),
    );
  },
  until: (name: string) => drawn(() => named(name)).then(() => true),
  read: () => ({
    window: box(document.querySelector(".floating-window")),
    body: box(document.querySelector(".floating-window-body")),
    acts: [...document.querySelectorAll(".floating-window-body .matter-window-acts button")].map(
      (each) => ({
        name: each.getAttribute("aria-label"),
        hit: hit(each),
        cut: each.scrollWidth > each.clientWidth,
        ...box(each),
      }),
    ),
    pill: box(document.querySelector(".window-pill")),
    dot: box(document.querySelector(".window-pill-dot")),
    menu: box(document.querySelector('[role="menu"]')),
    rows: [...document.querySelectorAll('[role="menu"] [role^="menuitem"]')].map((each) => ({
      name: each.querySelector(".matter-action-label")?.textContent,
      second: box(each.querySelector(".matter-action-detail")),
      keys: each.querySelector("kbd")?.textContent ?? null,
      words: box(each.querySelector(".matter-action-words"))?.left,
      hit: hit(each),
      ...box(each),
    })),
    sideways: document.documentElement.scrollWidth > innerWidth,
    page: document.querySelector(".floating-window-body")?.textContent,
  }),
});
