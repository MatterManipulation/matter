// @vitest-environment jsdom

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { useGluonHost } from "../src/renderer/gluon-host.tsx";
import { PageGluons } from "../src/renderer/page-gluons.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import {
  GLUON_SEARCH_SUPERSEDED,
  type GluonAddress,
  type GluonChange,
  type GluonRef,
  gluonKey,
} from "../src/sdk/gluons.ts";
import { GluonList } from "../src/ui/gluons/GluonList.tsx";
import { GluonRows } from "../src/ui/gluons/GluonRows.tsx";
import { GluonHostContext } from "../src/ui/gluons/host.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  localStorage.clear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

/** Code as installed and running, its sessions opened by a param of their own. */
const code: QuarkDescriptor = {
  manifest: {
    id: "code",
    title: "Code",
    version: "1.0.0",
    kit: "2026.11.30.05",
    description: "Coding sessions.",
    icon: "icon.svg",
    operations: [],
    window: { width: 600, height: 400 },
    gluons: { session: { title: "Coding session", place: "sessions", param: "session" } },
  },
  installation: "i-code",
  revision: "r1",
  enabled: true,
  status: "ready",
  run: "none",
  source: { kind: "folder", path: "/code" },
};
const session = (id: string): GluonRef => ({
  quark: { id: "code", installation: "i-code", title: "Code" },
  kind: "session",
  id,
  title: `${id} (saved)`,
});

/** Main's side of the page's gluons, as the supervisor answers: each gluon
 * the page newly names is described once, and one it names again is
 * already watched, so nothing more is said of it. */
function main(
  search: DesktopBridge["gluons"]["search"] = async () => ({
    ok: false,
    problem: { message: "Not here" },
  }),
) {
  let push: (changes: GluonChange[]) => void = () => {};
  let watched = new Set<string>();
  const bridge: Pick<DesktopBridge, "gluons"> = {
    gluons: {
      search,
      watch: async (gluons: GluonAddress[]) => {
        const now = new Set(gluons.map(gluonKey));
        const fresh = gluons.filter((gluon) => !watched.has(gluonKey(gluon)));
        watched = now;
        if (fresh.length)
          queueMicrotask(() =>
            push(
              fresh.map((gluon) => ({
                gluon,
                state: { type: "described", description: { title: `${gluon.id} live` } },
              })),
            ),
          );
      },
      retry: async () => {},
      onChange: (listener) => {
        push = listener;
        return () => {};
      },
    },
  };
  const page = new PageGluons(bridge.gluons);
  page.connect();
  return { bridge, page };
}

const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

test("a list's rows keep where they stand when it changes, though main says nothing more of them", async () => {
  const { bridge, page } = main();
  const place = { open: () => {}, turnOn: async () => {} };
  let hold: (held: GluonRef[]) => void = () => {};
  function Page() {
    const host = useGluonHost({ bridge, gluons: page, quarks: [code], place });
    const [held, setHeld] = useState([session("a")]);
    hold = setHeld;
    return (
      <GluonHostContext.Provider value={host}>
        <GluonList held={held} onChange={setHeld} listKey="project" label="Gluons" />
      </GluonHostContext.Provider>
    );
  }
  await act(async () => root.render(<Page />));
  await settled();
  expect(container.textContent).toContain("a live");
  await act(async () => hold([session("b"), session("a")]));
  await settled();
  expect(container.textContent).toContain("b live");
  expect(container.textContent).toContain("a live");
});

test("a gluon's box opens its owner's window at its kind's place, the ID in the kind's param", async () => {
  const { bridge, page } = main();
  const opened: unknown[] = [];
  const place = {
    open: (...open: unknown[]) => void opened.push(open),
    turnOn: async () => {},
  };
  function Page() {
    const host = useGluonHost({ bridge, gluons: page, quarks: [code], place });
    return (
      <GluonHostContext.Provider value={host}>
        <GluonRows gluons={[session("s-1")]} label="Gluons" previews />
      </GluonHostContext.Provider>
    );
  }
  await act(async () => root.render(<Page />));
  await settled();
  const open = [...container.querySelectorAll("button")].find((button) =>
    button.getAttribute("aria-label")?.endsWith(" in Code"),
  );
  await act(async () => open?.click());
  expect(opened).toEqual([["code", { view: "sessions", params: { session: "s-1" } }]]);
});

test("a picker's search replaced by another caller's asks again by itself, once", async () => {
  const replaced = {
    ok: false as const,
    problem: {
      code: GLUON_SEARCH_SUPERSEDED,
      message: "A newer search of Code replaced this one.",
    },
  };
  const asked: number[] = [];
  const picked = async (answers: (ask: number) => boolean) => {
    const { bridge, page } = main(async () => {
      asked.push(asked.length);
      return answers(asked.length)
        ? { ok: true, page: { items: [session("s-1")], more: false } }
        : replaced;
    });
    const place = { open: () => {}, turnOn: async () => {} };
    function Page() {
      const host = useGluonHost({ bridge, gluons: page, quarks: [code], place });
      return (
        <GluonHostContext.Provider value={host}>
          <GluonList held={[]} onChange={() => {}} listKey="project" label="Gluons" />
        </GluonHostContext.Provider>
      );
    }
    await act(async () => root.render(<Page />));
    const add = [...container.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === "Add from a quark",
    );
    await act(async () => add?.click());
    await settled();
    await settled();
  };
  await picked((ask) => ask > 1);
  expect(asked).toHaveLength(2);
  expect(container.querySelector('[role="option"]')?.textContent).toBe("s-1 (saved)");
  expect(container.textContent).not.toContain(replaced.problem.message);

  // Replaced again, it says so: two callers asking again would replace each other for good.
  asked.length = 0;
  await act(async () => root.unmount());
  root = createRoot(container);
  await picked(() => false);
  expect(asked).toHaveLength(2);
  expect(container.textContent).toContain(replaced.problem.message);
});
