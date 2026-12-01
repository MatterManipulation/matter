// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { MatterApp } from "../src/renderer/App.tsx";
import type { UpdatesBridge } from "../src/renderer/bridges.ts";
import type { UpdateReady, UpdatesView } from "../src/sdk/updates.ts";
import { WAIT_SHOWN_AFTER_MS } from "../src/ui/shown-wait.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { layoutStubs } from "./message-box-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  layoutStubs();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const MARK = 'button[aria-haspopup="menu"][aria-label^="Matter"]';
const named = (label: string) =>
  container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
const exact = (text: string) =>
  [...container.querySelectorAll("button")].find((item) => item.textContent === text) ?? null;
const shows = (text: string) => container.textContent?.includes(text) ?? false;
async function click(element: Element | null) {
  if (!(element instanceof HTMLElement)) throw new Error("not found");
  await act(async () => element.click());
}

async function openMenu() {
  const mark = container.querySelector(MARK);
  if (mark?.getAttribute("aria-expanded") !== "true") await click(mark);
}

/** Matter with its update at `view` (none yet while `held`), and a way to
 * push the next; a check asked of it runs as `checking` says. */
async function matter(
  view: UpdatesView,
  held = false,
  inApp = true,
  checking: () => Promise<void> = async () => {},
) {
  let pushed: (next: UpdatesView) => void = () => {};
  const apply = vi.fn(async (_shown: UpdateReady) => {});
  const download = vi.fn(async () => {});
  const check = vi.fn(checking);
  const bridge = desktopBridge({
    inApp,
    state: async () => ({
      quarks: [],
      hostStatus: "ready",
      permissions: { installations: {}, seeWindows: true },
    }),
    updates: {
      snapshot: () => (held ? new Promise<UpdatesView>(() => {}) : Promise.resolve(view)),
      subscribe: (listener) => {
        pushed = listener;
        return () => {};
      },
      apply,
      download,
      check,
    } satisfies UpdatesBridge as UpdatesBridge,
  });
  await act(async () => root.render(<MatterApp bridge={bridge} />));
  await act(async () => {});
  return { apply, download, check, push: (next: UpdatesView) => act(async () => pushed(next)) };
}

async function openMatterSettings() {
  await openMenu();
  await click(named("Settings"));
  await click(exact("About"));
}

const READY: UpdatesView = {
  version: "2026.11.01.10",
  status: { kind: "upToDate" },
  ready: { version: "2026.11.01.11", how: "restart" },
};

test("a Matter ready to run shows in the mark's menu, and Restart says so at once and goes once", async () => {
  const { apply: restart } = await matter(READY);
  await openMenu();
  expect(shows("Matter 2026.11.01.11 is ready")).toBe(true);
  await click(named("Restart: Matter 2026.11.01.11 is ready"));
  expect(restart).toHaveBeenCalledExactlyOnceWith({ version: "2026.11.01.11", how: "restart" });
  await openMenu();
  expect(shows("Matter is restarting…")).toBe(true);
  expect(named("Restart: Matter 2026.11.01.11 is ready")).toBeNull();
  await click(named("Settings"));
  await click(exact("About"));
  expect(shows("Matter is restarting…")).toBe(true);
  expect(exact("Restart")?.disabled).toBe(true);
  expect(restart).toHaveBeenCalledOnce();
});

test("in a page on another device, a Matter ready to run says it is done on the computer where Restart is, in the mark's menu and Settings", async () => {
  const { apply: restart } = await matter(READY, false, false);
  await openMenu();
  expect(shows("Matter 2026.11.01.11 is ready")).toBe(true);
  expect(named("Restart: Matter 2026.11.01.11 is ready")).toBeNull();
  expect(container.querySelector(".nucleus-updates .matter-on-the-computer")?.textContent).toBe(
    "Update from Matter on computer.",
  );
  await click(named("Settings"));
  await click(exact("About"));
  expect(shows("Matter 2026.11.01.11 is ready")).toBe(true);
  expect(exact("Restart")).toBeNull();
  expect(container.querySelector(".matter-setting .matter-on-the-computer")?.textContent).toBe(
    "Update from Matter on computer.",
  );
  expect(restart).not.toHaveBeenCalled();
});

test("a new app's installer is offered as Install, which says Matter is closing and carries what was shown", async () => {
  const { apply } = await matter({
    version: "2026.11.01.10",
    status: { kind: "upToDate" },
    ready: { version: "2026.11.02.10", how: "install" },
  });
  await openMenu();
  await click(named("Install: Matter 2026.11.02.10 is ready"));
  expect(apply).toHaveBeenCalledExactlyOnceWith({ version: "2026.11.02.10", how: "install" });
  await openMenu();
  expect(shows("Matter is closing…")).toBe(true);
  expect(shows("restarting")).toBe(false);
  await click(named("Settings"));
  await click(exact("About"));
  expect(exact("Install")?.disabled).toBe(true);
  expect(apply).toHaveBeenCalledOnce();
});

test("a Matter that needs a newer app offers its download, and an up-to-date one adds no row", async () => {
  const { download, push } = await matter({
    version: "2026.11.01.10",
    status: { kind: "freshDownload", version: "2026.11.02.10" },
  });
  await openMenu();
  await click(named("Open download page: Matter 2026.11.02.10 needs a new download"));
  expect(download).toHaveBeenCalledOnce();
  await push({ version: "2026.11.01.10", status: { kind: "upToDate" } });
  await openMenu();
  expect(shows("A new Matter")).toBe(false);
  expect(shows("is ready")).toBe(false);
});

test("a week with no check that read and trusted the feed says so in the mark's menu and Settings, with the download page", async () => {
  const { download, push } = await matter({
    version: "2026.11.01.10",
    status: { kind: "failed", message: "Matter couldn't reach its site" },
    feedStale: true,
  });
  const line = "Matter hasn't been able to check for updates for a week";
  await openMenu();
  await click(named(`Open download page: ${line}`));
  expect(download).toHaveBeenCalledOnce();
  await openMatterSettings();
  expect(shows(line)).toBe(true);
  await click(exact("Open download page"));
  expect(download).toHaveBeenCalledTimes(2);
  await push({ version: "2026.11.01.10", status: { kind: "upToDate" } });
  expect(shows(line)).toBe(false);
});

test("a release this Matter can't update to by itself says so in the mark's menu and Settings, with the download page", async () => {
  const { download } = await matter({
    version: "2026.11.01.10",
    status: { kind: "outOfReach", version: "2026.11.02.10" },
  });
  const line = "Matter 2026.11.02.10 is out, but this Matter can't update to it by itself";
  await openMenu();
  await click(named(`Open download page: ${line}`));
  expect(download).toHaveBeenCalledOnce();
  await openMatterSettings();
  expect(shows(line)).toBe(true);
  await click(exact("Open download page"));
  expect(download).toHaveBeenCalledTimes(2);
});

test("a full disk shows in the mark's menu, beside a version ready too, as Settings → Updates says it", async () => {
  const { push } = await matter({
    version: "2026.11.01.10",
    status: { kind: "noSpace", version: "2026.11.01.12" },
  });
  await openMenu();
  expect(shows("There isn't enough disk space for Matter 2026.11.01.12")).toBe(true);
  await push({ ...READY, status: { kind: "noSpace", version: "2026.11.01.12" } });
  expect(named("Restart: Matter 2026.11.01.11 is ready")).not.toBeNull();
  expect(shows("There isn't enough disk space for Matter 2026.11.01.12")).toBe(true);
});

test("Settings → Updates shows the version running and where its update stands", async () => {
  const { push, apply: restart } = await matter({
    version: "2026.11.01.10",
    status: { kind: "checking" },
  });
  await openMatterSettings();
  expect(shows("Version 2026.11.01.10")).toBe(true);
  expect(shows("Checking for updates…")).toBe(true);

  await push({
    version: "2026.11.01.10",
    status: { kind: "downloading", version: "2026.11.01.11", received: 30, size: 120 },
  });
  const progress = container.querySelector<HTMLProgressElement>(
    'progress[aria-label="Downloading Matter 2026.11.01.11"]',
  );
  expect([progress?.value, progress?.max]).toEqual([30, 120]);

  await push({
    version: "2026.11.01.10",
    status: { kind: "failed", message: "Matter couldn't reach its site" },
  });
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Matter couldn't reach its site",
  );

  await push(READY);
  expect(shows("Matter 2026.11.01.11 is ready")).toBe(true);
  await click(exact("Restart"));
  expect(restart).toHaveBeenCalledOnce();

  await push({
    version: "2026.11.01.10",
    status: { kind: "upToDate" },
    didntStart: "2026.11.01.12",
  });
  expect(shows("Up to date")).toBe(true);
  expect(shows("Matter 2026.11.01.12 didn't start, so you're on the previous version.")).toBe(true);
});

test("a ready version stays offered beside a later failed check, and beside a newer one's download", async () => {
  const { push } = await matter({ ...READY, status: { kind: "failed", message: "No site" } });
  await openMatterSettings();
  expect(shows("Matter 2026.11.01.11 is ready")).toBe(true);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await push({
    ...READY,
    status: { kind: "downloading", version: "2026.11.01.12", received: 5, size: 10 },
  });
  expect(shows("Matter 2026.11.01.11 is ready")).toBe(true);
  expect(
    container.querySelector('progress[aria-label="Downloading Matter 2026.11.01.12"]'),
  ).not.toBeNull();
});

test("a full disk shows beside a version ready, as the person frees space for the next", async () => {
  await matter({ ...READY, status: { kind: "noSpace", version: "2026.11.01.12" } });
  await openMatterSettings();
  expect(shows("Matter 2026.11.01.11 is ready")).toBe(true);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "There isn't enough disk space for Matter 2026.11.01.12",
  );
});

test("Settings → Updates says it is reading before main first answers", async () => {
  await matter(READY, true);
  await openMatterSettings();
  expect(container.querySelector('[role="status"]')?.textContent).toBe("Reading Matter's version…");
});

test("a Matter that takes no updates shows only its version", async () => {
  await matter({ version: "2026.11.01.10", status: { kind: "off" } });
  await openMatterSettings();
  expect(shows("Version 2026.11.01.10")).toBe(true);
  expect(shows("Up to date")).toBe(false);
  expect(shows("Checking")).toBe(false);
  expect(exact(CHECK)).toBeNull();
});

const CHECK = "Check for updates";

test("Check for updates sits under Version: a press checks now, says it is checking once the wait lasts, and ends on what the row says", async () => {
  const checked = Promise.withResolvers<void>();
  const { push, check } = await matter(
    { version: "2026.11.01.10", status: { kind: "upToDate" } },
    false,
    true,
    () => checked.promise,
  );
  await openMatterSettings();
  expect(shows("Up to date")).toBe(true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await click(exact(CHECK));
    expect(check).toHaveBeenCalledOnce();
    // A check that answers at once shows no wait.
    expect(shows("Checking for updates…")).toBe(false);
    await act(async () => vi.advanceTimersByTime(WAIT_SHOWN_AFTER_MS));
    expect(shows("Checking for updates…")).toBe(true);
    expect(shows("Up to date")).toBe(false);
    // While it runs, it is pressed once.
    expect(exact(CHECK)?.disabled).toBe(true);
    // What the check finds is said as it comes: its download.
    await push({
      version: "2026.11.01.10",
      status: { kind: "downloading", version: "2026.11.01.11", received: 1, size: 2 },
    });
    expect(shows("Checking for updates…")).toBe(false);
    expect(shows("Downloading Matter 2026.11.01.11…")).toBe(true);
    await push(READY);
    await act(async () => {
      checked.resolve();
      await checked.promise;
    });
    await act(async () => vi.advanceTimersByTime(WAIT_SHOWN_AFTER_MS));
  } finally {
    vi.useRealTimers();
  }
  expect(shows("Matter 2026.11.01.11 is ready")).toBe(true);
  expect(shows("Checking for updates…")).toBe(false);
  // The row is Restart's alone: Restart runs the newest on disk, and the
  // hourly check and the one after the restart find a newer one.
  expect(exact(CHECK)).toBeNull();
});

test("with a version ready, Check for updates isn't offered, beside a newer one's download too", async () => {
  const { push } = await matter(READY);
  await openMatterSettings();
  expect(exact("Restart")).not.toBeNull();
  expect(exact(CHECK)).toBeNull();
  await push({
    ...READY,
    status: { kind: "downloading", version: "2026.11.01.12", received: 5, size: 10 },
  });
  expect(shows("Downloading Matter 2026.11.01.12…")).toBe(true);
  expect(exact(CHECK)).toBeNull();
});

test("after a failed check or download, its line says what failed and the same action tries again", async () => {
  const { check } = await matter({
    version: "2026.11.01.10",
    status: { kind: "failed", message: "Matter 2026.11.01.11 couldn't be downloaded" },
  });
  await openMatterSettings();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Matter 2026.11.01.11 couldn't be downloaded",
  );
  await click(exact(CHECK));
  expect(check).toHaveBeenCalledOnce();
});
