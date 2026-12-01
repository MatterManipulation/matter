// @vitest-environment jsdom
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { type Standing, standingWords } from "../src/contract/computers.ts";
import { type HomeWindow, MatterMenu } from "../src/renderer/MatterMenu.tsx";
import { type ComputerFacts, factsAtom } from "../src/renderer/shell/computers.ts";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { WAIT_SHOWN_AFTER_MS } from "../src/ui/shown-wait.ts";
import { desktopBridge } from "./bridge-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const windows: HomeWindow[] = [
  {
    id: "conversation",
    title: { quark: "Matter", icon: { kind: "matter", window: "conversation" } },
    front: false,
  },
  {
    id: "quark:terminal",
    title: { quark: "Terminal", place: "Home", computer: { name: "Mac", icon: "laptop" } },
    front: true,
  },
  { id: "quark:notes", title: { quark: "Notes", place: "Groceries" }, front: false },
  // Saved on Mini, which is away: its row keeps Mini's name from the roster.
  { id: "quark:board", title: { quark: "Board" }, front: false, computer: "mini" },
];

/** The page's registry, to change where it stands with a computer as its reacher would. */
let registry: AtomRegistry.AtomRegistry | undefined;
function Registry() {
  registry = useContext(RegistryContext);
  return null;
}

/** Home, or the desktop's menu, with Studio connected and Mini where `mini`
 * says, a try for it under way while `trying`. */
async function draw(home: boolean, mini: Standing = { kind: "unreachable" }, trying = false) {
  const picked: string[] = [];
  const dropped: string[] = [];
  const closed: boolean[] = [];
  const tried: string[] = [];
  const studio = { id: "studio", name: "Studio", origin: "https://studio.example.ts.net:4000" };
  const away = { id: "mini", name: "Mini", origin: "https://mini.example.ts.net:4000" };
  await act(async () =>
    root.render(
      <ShellAtoms
        bridge={desktopBridge({
          computers: {
            ...desktopBridge().computers,
            snapshot: async () => ({ ok: true, computers: [studio, away] }),
          },
        })}
        starting={[
          [
            factsAtom,
            {
              studio: {
                reach: { kind: "connected" },
                trying: false,
                asked: false,
                tryNow: () => tried.push("studio"),
              },
              // As Mini's reach does: the try it starts is under way.
              mini: {
                reach: mini,
                trying,
                asked: false,
                tryNow: () => {
                  tried.push("mini");
                  registry?.update(
                    factsAtom,
                    ({ mini: own, ...others }): Readonly<Record<string, ComputerFacts>> => ({
                      ...others,
                      mini: { ...own, trying: true, asked: true },
                    }),
                  );
                },
              },
            },
          ],
        ]}
      >
        <Registry />
        <MatterMenu
          summary={{
            items: [],
            tone: "ok",
            title: "Ready",
            issues: 0,
            changing: 0,
            worst: undefined,
            needUpdate: 0,
            changes: undefined,
          }}
          heading={{ line: "Ready", tone: "ok", attention: false }}
          needs={{}}
          open={() => false}
          arrangement="tiles"
          onArrangement={() => {}}
          onQuark={() => {}}
          onSetUp={() => {}}
          onSettings={() => {}}
          onMarketplace={() => {}}
          onConversation={() => {}}
          onActiveConversation={() => {}}
          onFarAsk={() => {}}
          onAddQuarks={() => {}}
          updates={0}
          onUpdates={() => {}}
          matterUpdates={[]}
          close={() => closed.push(true)}
          onSearch={() => {}}
          {...(home
            ? {
                home: {
                  windows,
                  onWindow: (id: string) => picked.push(id),
                  onClose: (id: string) => dropped.push(id),
                  search: <input aria-label="Search or ask Matter" />,
                },
              }
            : {})}
        />
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
  return { picked, dropped, closed, tried };
}

const items = () =>
  [...container.querySelectorAll<HTMLElement>('[role^="menuitem"]')].map(
    (item) => item.getAttribute("aria-label") ?? item.textContent,
  );

test("home says who is away and what to check, lists every open window, the one in front marked, and has its search at its foot", async () => {
  const { picked, dropped, closed, tried } = await draw(true);
  expect(items()).toEqual([
    "Matter",
    "Close Matter",
    "Terminal · Home · Mac",
    "Close Terminal · Home · Mac",
    "Notes · Groceries",
    "Close Notes · Groceries",
    "Board",
    "Close Board",
    "Try Mini now",
    "Ask Matter to make a quark",
    "Settings",
    "Marketplace",
  ]);
  // One line for the computer away, none for the one that answers.
  expect(
    [...container.querySelectorAll('[role="status"]')].map((line) => line.textContent),
  ).toEqual(["Mini isn't reachable. Check Matter there and Tailscale on both."]);
  // Try now tries that computer at once, and the line says so while it tries.
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Try Mini now"]')?.click(),
  );
  expect(tried).toEqual(["mini"]);
  expect(
    [...container.querySelectorAll('[role="status"]')].map((line) => line.textContent),
  ).toEqual(["Connecting to Mini"]);
  expect(closed).toEqual([]);
  const rows = [...container.querySelectorAll<HTMLElement>(".nucleus-window")];
  expect(rows.map((row) => row.getAttribute("aria-current"))).toEqual([null, "true", null, null]);
  // Its computer at the row's end, where several run its quark, or while it is away.
  expect(
    rows.map(
      (row) =>
        row.querySelector(".matter-computer-mark")?.getAttribute("aria-label") ??
        row.querySelector(".nucleus-row-computer")?.textContent,
    ),
  ).toEqual([undefined, "Mac", undefined, "Mini"]);
  // Its quark, then its place, apart.
  expect(rows[1]?.querySelector(".nucleus-window-quark")?.textContent).toBe("Terminal");
  expect(rows[1]?.querySelector(".nucleus-window-place")?.textContent).toBe("Home");
  // A group of its own, named, and the search last, which no menu holds.
  expect(rows[0]?.closest('[role="group"]')?.getAttribute("aria-label")).toBe("Open");
  const search = container.querySelector('input[aria-label="Search or ask Matter"]');
  expect(search?.closest('[role="menu"]')).toBeNull();
  expect(search?.closest(".matter-dock-foot")).toBe(container.lastElementChild);
  // A row's × closes its window: home stays, and the next row's takes the focus.
  const closes = [...container.querySelectorAll<HTMLElement>(".nucleus-window-close")];
  await act(async () => closes[1]?.click());
  expect(dropped).toEqual([windows[1]?.id]);
  expect(closed).toEqual([]);
  expect(document.activeElement).toBe(closes[2]);
  // A row puts its window in front.
  await act(async () => rows[2]?.click());
  expect(picked).toEqual(["quark:notes"]);
  expect(closed).toEqual([true]);
});

test("the desktop's menu keeps how windows sit, lists no windows, and says a computer that isn't well as home does", async () => {
  await draw(false);
  expect(items()).toContain("Main + stack");
  expect(container.querySelector(".nucleus-window")).toBeNull();
  expect(container.querySelector(".nucleus-away")?.textContent).toBe(
    "Mini isn't reachable. Check Matter there and Tailscale on both.Try now",
  );
});

test.each([
  ["unreachable", true],
  ["outdated", true],
  ["another", false],
  ["unpaired", false],
] as const)(
  "home says a computer that is %s in the words every place says it; Try now offered: %s",
  async (kind, offered) => {
    await draw(true, { kind });
    const { said, check } = standingWords({ kind }, "Mini", "link");
    const dedupCheck =
      check === "Check Matter on Mini and Tailscale on both."
        ? "Check Matter there and Tailscale on both."
        : check;
    expect(container.querySelector(".nucleus-away")?.textContent).toBe(
      `${said} ${dedupCheck}${offered ? "Try now" : ""}`,
    );
    // Only what its reach tries again by itself can be hurried; the others wait for the person.
    expect(container.querySelector(".nucleus-away-try") !== null).toBe(offered);
  },
);

test("while a try of its reach's own is under way, home says it connects once the try has lasted the timing rule's delay, and offers no second", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  await draw(true, { kind: "outdated" }, true);
  // A try that ends sooner changes no word.
  expect(container.querySelector(".nucleus-away")?.textContent).not.toContain("Connecting");
  await act(async () => void vi.advanceTimersByTime(WAIT_SHOWN_AFTER_MS));
  expect(container.querySelector(".nucleus-away")?.textContent).toBe("Connecting to Mini");
  expect(container.querySelector(".nucleus-away .matter-working")).not.toBeNull();
  expect(container.querySelector(".nucleus-away-try")).toBeNull();
});
