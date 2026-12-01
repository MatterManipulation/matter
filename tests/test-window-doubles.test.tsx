// @vitest-environment jsdom
// @matter/testing's three host doubles: testGluons, testWebPages, testLoopback,
// exercising both configured success and explicit non-sunny defaults/outcomes.
import { GluonBox, GluonList } from "@matter/ui";
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { GluonRef } from "../src/sdk/gluons.ts";
import { useLoopbackPort } from "../src/sdk/loopback-port.ts";
import { LoopbackView } from "../src/sdk/loopback-view.tsx";
import { WebSurface, type WebSurfaceRef } from "../src/sdk/web-surface.tsx";
import { useComputer } from "../src/sdk/window/everywhere.tsx";
import {
  testGluons,
  testLoopback,
  testPeers,
  testWebPages,
  testWindowPort,
} from "../src/testing/index.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const item: GluonRef = {
  quark: { id: "draw", installation: "draw-1", title: "Draw" },
  kind: "board",
  id: "b1",
  title: "Launch plan",
};

const flush = () => act(async () => new Promise<void>((done) => setTimeout(done, 0)));

test("testGluons renders GluonBox, opens the picker to find items, describes watched items, and records opened", async () => {
  const picked: GluonRef[][] = [];
  const gluons = testGluons({
    describe: (ref) => ({ state: "live", title: ref.title, status: "Ready", needsYou: false }),
    find: () => [item],
    Box: ({ gluon, fill }) => <output data-fill={String(Boolean(fill))}>{gluon.title}</output>,
  });
  await act(async () =>
    root.render(
      gluons.wrap(
        <>
          <GluonBox gluon={item} fill />
          <GluonList
            held={[]}
            onChange={(next) => void picked.push([...next])}
            listKey="k1"
            label="Held"
          />
        </>,
      ),
    ),
  );
  expect(host.querySelector("output")?.textContent).toBe("Launch plan");
  expect(host.querySelector("output")?.getAttribute("data-fill")).toBe("true");
  // Open the picker and actually pick the item returned by `find`.
  const addBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent?.trim()) === "Add from a quark",
  );
  expect(addBtn).toBeDefined();
  await act(async () => addBtn?.click());
  await flush();
  const option = host.querySelector<HTMLElement>('[role="option"]');
  expect(option?.textContent).toContain("Launch plan");
  await act(async () => option?.click());
  expect(picked).toEqual([[item]]);

  // Render with the item held and open it.
  await act(async () =>
    root.render(
      gluons.wrap(<GluonList held={[item]} onChange={() => {}} listKey="k1" label="Held" />),
    ),
  );
  expect(host.textContent).toContain("Ready");
  const openBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find((each) =>
    (each.getAttribute("aria-label") ?? "").includes("Open"),
  );
  expect(openBtn).toBeDefined();
  await act(async () => openBtn?.click());
  expect(gluons.opened).toEqual([item]);
});

test("testGluons non-sunny defaults: unspecified watch is removed, empty search settles, unconfigured turnOn/retry reject", async () => {
  // Unspecified watch reports `{ state: "removed" }` instead of hanging in opening.
  const empty = testGluons();
  await act(async () =>
    root.render(
      empty.wrap(<GluonList held={[item]} onChange={() => {}} listKey="k-removed" label="Held" />),
    ),
  );
  expect(host.textContent).toContain("removed");

  // Unconfigured `retry` rejects rather than silently succeeding: the item
  // reverts from opening back to its failure + Try again button.
  const failed = testGluons({
    describe: () => ({ state: "failed", message: "Connection dropped." }),
  });
  await act(async () =>
    root.render(
      failed.wrap(<GluonList held={[item]} onChange={() => {}} listKey="k-failed" label="Held" />),
    ),
  );
  expect(host.textContent).toContain("Connection dropped.");
  const retryBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (each) => each.textContent?.trim() === "Try again",
  );
  expect(retryBtn).toBeDefined();
  await act(async () => retryBtn?.click());
  await flush();
  // Rejection restored the failed state instead of hanging in opening.
  expect(host.textContent).toContain("Connection dropped.");
  expect(
    [...host.querySelectorAll<HTMLButtonElement>("button")].some(
      (each) => each.textContent?.trim() === "Try again",
    ),
  ).toBe(true);

  // Off quark and search failures are surfaced explicitly; unconfigured `turnOn`
  // rejects without pretending the quark turned on or re-searching it.
  let searches = 0;
  const offQuark = testGluons({
    describe: () => ({ state: "off" }),
    search: (_query, _signal, events) => {
      searches += 1;
      const target = { quark: item.quark, icon: "" };
      events.asked([target]);
      events.failed(target, { message: "Draw could not search." });
      events.off([{ quark: { id: "notes", installation: "notes-1", title: "Notes" }, icon: "" }]);
    },
  });
  await act(async () =>
    root.render(
      offQuark.wrap(<GluonList held={[item]} onChange={() => {}} listKey="k-off" label="Held" />),
    ),
  );
  const turnOnBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (each) => each.textContent?.trim() === "Turn on",
  );
  expect(turnOnBtn).toBeDefined();
  await act(async () => turnOnBtn?.click());
  await flush();
  // Still off, button re-enabled after rejection.
  expect(
    [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (each) => each.textContent?.trim() === "Turn on",
    )?.disabled,
  ).toBe(false);

  const addBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent?.trim()) === "Add from a quark",
  );
  await act(async () => addBtn?.click());
  await flush();
  expect(host.textContent).toContain("Draw could not search.");
  expect(host.textContent).toContain("Notes is off");
  const pickerTurnOn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (each) => each.textContent?.trim() === "Turn on" && each !== turnOnBtn,
  );
  const beforeTurnOn = searches;
  await act(async () => pickerTurnOn?.click());
  await flush();
  // Rejection prevented `onOn` from pretending the quark turned on.
  expect(searches).toBe(beforeTurnOn);
});

test("testWebPages tracks places, overlays, focusRequests (ignoring inert/covered), end(handle), and unavailable", async () => {
  const pages = testWebPages({ elsewhere: "Shown in Browser" });
  const surfaceRef = { current: null as WebSurfaceRef | null };
  function Surface({
    second,
    inert,
    cover,
  }: {
    second?: boolean;
    inert?: boolean;
    cover?: { label: string };
  }) {
    const ref = useRef<WebSurfaceRef>(null);
    return (
      <>
        <div inert={inert || undefined}>
          <WebSurface
            handle="h1"
            label="First"
            cover={cover}
            ref={(node) => {
              ref.current = node;
              surfaceRef.current = node;
            }}
          >
            <span>Over first</span>
          </WebSurface>
        </div>
        {second && (
          <WebSurface handle="h1" label="Second">
            <span>Over second</span>
          </WebSurface>
        )}
      </>
    );
  }
  await act(async () => root.render(pages.wrap(<Surface />)));
  expect(pages.handles()).toEqual(["h1"]);
  expect(pages.places("h1")).toEqual(["here"]);
  expect(pages.over("h1")).toBe("Over first");

  // Focus request succeeds when in reach and uncovered.
  await act(async () => surfaceRef.current?.focus());
  expect(pages.focusRequests).toEqual(["h1"]);

  // Inert ancestor prevents focus request from being accepted.
  await act(async () => root.render(pages.wrap(<Surface inert />)));
  await act(async () => surfaceRef.current?.focus());
  expect(pages.focusRequests).toEqual(["h1"]);

  // Covered surface ignores focus request.
  await act(async () => root.render(pages.wrap(<Surface cover={{ label: "Paused" }} />)));
  await act(async () => surfaceRef.current?.focus());
  expect(pages.focusRequests).toEqual(["h1"]);

  // Second place takes over; first shows elsewhere.
  await act(async () => root.render(pages.wrap(<Surface second />)));
  expect(pages.places("h1")).toEqual(["elsewhere", "here"]);
  expect(host.textContent).toContain("Shown in Browser");
  expect(pages.over("h1")).toBe("Over second");

  // Guest ending clears active places and removes overlay.
  await act(async () => pages.end("h1"));
  expect(pages.handles()).toEqual([]);
  expect(pages.over("h1")).toBe("");

  // Device where web pages are unavailable (`nowhere`).
  const phonePages = testWebPages({ unavailable: "Web pages show in Matter on tower." });
  await act(async () => root.render(phonePages.wrap(<WebSurface handle="h2" label="Tab" />)));
  expect(phonePages.places("h2")).toEqual(["unavailable"]);
  expect(host.textContent).toContain("Web pages show in Matter on tower.");
});

test("testLoopback rejects unconfigured show/check/forward and drives configured success and omission", async () => {
  const port = testWindowPort();
  const peers = testPeers([{ name: "tower", port, here: false }]);
  function Remote() {
    const carried = useLoopbackPort(5173);
    const computer = useComputer();
    if (!computer) throw new Error("Expected computer");
    return (
      <>
        <output>
          {carried.kind === "open"
            ? carried.url
            : carried.kind === "failed"
              ? `failed:${carried.problem.message}`
              : carried.kind}
        </output>
        <LoopbackView computer={computer} url="http://localhost:5173/" fallback={<p>Fallback</p>} />
      </>
    );
  }

  // Unconfigured testLoopback() does NOT pretend a remote page is open.
  const unconfigured = testLoopback();
  await act(async () => root.render(unconfigured.wrap(peers.window(<Remote />).element)));
  await flush();
  expect(host.querySelector("webview")).toBeNull();
  expect(host.querySelector("output")?.textContent).toContain("failed:");
  expect(host.textContent).toContain("not configured in this test");

  // Explicitly configured show/check/forward succeeds.
  const asked: string[] = [];
  const configured = testLoopback({
    show: async (id) => {
      asked.push(`show:${id}`);
      return `loopback:${id}`;
    },
    check: async (_id, url) => {
      asked.push(`check:${url}`);
    },
    forward: async (computer, _installation, remotePort) => {
      asked.push(`forward:${computer}:${remotePort}`);
      return { port: 6100, end: () => void asked.push("end:6100") };
    },
  });
  await act(async () => root.render(configured.wrap(peers.window(<Remote />).element)));
  await flush();
  expect(host.querySelector("output")?.textContent).toBe("http://127.0.0.1:6100");
  expect(host.querySelector("webview")?.getAttribute("partition")).toBe("loopback:tower");
  expect(asked).toContain("show:tower");
  expect(asked).toContain("forward:tower:5173");

  // Omitting loopback acts as a device that carries no loopback (a phone).
  await act(async () => root.render(peers.window(<Remote />).element));
  expect(asked).toContain("end:6100");
  expect(host.querySelector("output")?.textContent).toBe("unavailable");
  expect(host.querySelector("p")?.textContent).toBe("Fallback");
});
