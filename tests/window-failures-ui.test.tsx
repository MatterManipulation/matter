// @vitest-environment jsdom
// A window that fails as it is drawn takes down itself alone, offers Close,
// and one that failed as two starts in a row starts closed: a crash is never kept.
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { WindowBoundary } from "../src/renderer/WindowBoundary.tsx";
import type { WindowId } from "../src/renderer/window-area.ts";
import { EMPTY_AREA, opened } from "../src/renderer/window-area.ts";
import { windowClosed, windowFailed, withoutFailing } from "../src/renderer/window-failures.ts";
import { desktopBridge } from "./bridge-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  // What React writes of a throw it caught: the test's own, on purpose.
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const SETTINGS = "settings" as WindowId;
function Broken(): never {
  throw new Error("Object.groupBy is not a function");
}

/** Settings drawn in its boundary, failing or not, as one page start does. */
const draw = (fails: boolean, onClose = () => {}, owner?: string) =>
  act(async () =>
    root.render(
      <WindowBoundary id={SETTINGS} owner={owner} name="Settings" onClose={onClose}>
        {fails ? <Broken /> : <p>Settings drew</p>}
      </WindowBoundary>,
    ),
  );

test("a window that throws as it draws says it stopped working, and Close takes it away", async () => {
  const closed: string[] = [];
  await draw(true, () => closed.push("settings"));
  expect(container.textContent).toContain("Settings stopped working");
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((each) => each.textContent === "Close Settings")
      ?.click(),
  );
  expect(closed).toEqual(["settings"]);
});

test("a window that failed as two starts in a row drew it starts closed, said once; one drawn between starts afresh", async () => {
  const area = opened(EMPTY_AREA, "settings");
  await draw(true);
  await act(async () => root.unmount());
  root = createRoot(container);
  // Drawn once in between: its failures in a row end.
  await draw(false);
  await act(async () => root.unmount());
  root = createRoot(container);
  await draw(true);
  expect(withoutFailing(area)).toEqual({ area, closed: [] });
  await act(async () => root.unmount());
  root = createRoot(container);
  await draw(true);
  const started = withoutFailing(area);
  expect(started.area.open).toEqual([]);
  expect(started.closed).toEqual(["Settings"]);
  // Said once: the next start opens what it is given again.
  expect(withoutFailing(area)).toEqual({ area, closed: [] });
});

test("the page starts with a window that failed twice in a row closed, says so, and keeps it closed", async () => {
  saveArea(opened(EMPTY_AREA, "settings"));
  localStorage.setItem("matter:ui:window-failures:v1", JSON.stringify({ settings: { "": 2 } }));
  await act(async () => root.render(<MatterApp bridge={desktopBridge()} />));
  await act(async () => {});
  expect(container.querySelector('[role="dialog"][aria-label="Settings"]')).toBeNull();
  expect(document.body.textContent).toContain(
    "Settings stopped working twice, so it starts closed.",
  );
  // Its record goes with it: the next start opens what is kept then.
  expect(localStorage.getItem("matter:ui:window-failures:v1")).toBe("{}");
});

/** Board's window, of `computer`, as the area keeps it. */
const boardOn = (computer: string) => opened(EMPTY_AREA, { quarkId: "board", number: 1, computer });

test("a window's failures are its own on each computer: one on studio and one on mac close nothing", () => {
  const area = boardOn("studio");
  const id = area.open[0] as WindowId;
  windowFailed(id, "studio");
  windowFailed(id, "mac");
  expect(withoutFailing(area).closed).toEqual([]);
  windowFailed(id, "studio");
  windowFailed(id, "studio");
  expect(withoutFailing(boardOn("mac")).closed).toEqual([]);
  windowFailed(id, "studio");
  windowFailed(id, "studio");
  expect(withoutFailing(area).closed).toEqual(["board"]);
});

test("a window closed takes its failures with it: the next window of its ID starts with none", () => {
  const area = opened(EMPTY_AREA, "settings");
  windowFailed(SETTINGS, undefined);
  windowClosed(SETTINGS);
  windowFailed(SETTINGS, undefined);
  expect(withoutFailing(area)).toEqual({ area, closed: [] });
});

test("a window that failed on one computer draws afresh once it shows another's", async () => {
  await draw(true, () => {}, "studio");
  expect(container.textContent).toContain("Settings stopped working");
  await draw(false, () => {}, "mac");
  expect(container.textContent).toBe("Settings drew");
});

test("closing a window in the page retires its failures, every computer's", async () => {
  saveArea(opened(EMPTY_AREA, "settings"));
  // A failure of when it was another computer's: drawing it now ends none of it.
  windowFailed(SETTINGS, "studio");
  await act(async () => root.render(<MatterApp bridge={desktopBridge()} />));
  await act(async () => {});
  await act(async () =>
    (container.querySelector('button[aria-label="Close Settings"]') as HTMLButtonElement).click(),
  );
  expect(JSON.parse(localStorage.getItem("matter:ui:window-failures:v1") ?? "{}")).toEqual({});
});

test("a window drawn well stays mounted as it changes computer", async () => {
  let mounts = 0;
  function Counted() {
    useEffect(() => {
      mounts += 1;
    }, []);
    return <p>Board drew</p>;
  }
  const drawOn = (owner: string) =>
    act(async () =>
      root.render(
        <WindowBoundary id={SETTINGS} owner={owner} name="Board" onClose={() => {}}>
          <Counted />
        </WindowBoundary>,
      ),
    );
  await drawOn("studio");
  await drawOn("mac");
  expect(mounts).toBe(1);
});
