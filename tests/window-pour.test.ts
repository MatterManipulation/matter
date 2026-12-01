import { expect, test } from "vitest";
import { respond, type WindowsShown } from "../src/renderer/use-window-requests.ts";
import type { WindowId } from "../src/renderer/window-area.ts";

/** Matter's window as an agent's open finds it, with `open` already open. */
function shown(
  open: WindowId[],
  poured: WindowId[],
  forming: Promise<void> = Promise.resolve(),
  home: WindowId[] = [],
): WindowsShown {
  return {
    windows: [],
    open,
    visible: open,
    layout: "tiles",
    workspaceShows: true,
    title: () => "Browser",
    close: () => {},
    openQuarkWindow: () =>
      ({
        ok: true,
        quark: { manifest: { id: "browser" } },
        id: "quark:browser",
      }) as unknown as ReturnType<WindowsShown["openQuarkWindow"]>,
    place: () => {},
    flash: () => {},
    raise: () => {},
    recording: { mark: () => {}, unmark: () => {}, follow: () => new Promise(() => {}) },
    quarkOn: () => undefined,
    pour: (id) => {
      poured.push(id);
      return forming;
    },
    pourHome: (id) => void home.push(id),
    phaseOf: () => "ready",
  } as WindowsShown;
}
const replies = { now: () => {}, afterRender: () => {}, afterPaint: () => {}, redraw: () => {} };

test("Matter pours into a window an agent opens, and not again into one already open", () => {
  const poured: WindowId[] = [];
  respond({ action: "open", quark: "browser" }, shown([], poured), replies);
  expect(poured).toEqual(["quark:browser"]);
  respond({ action: "open", quark: "browser" }, shown(["quark:browser"], poured), replies);
  expect(poured).toEqual(["quark:browser"]);
});

test("a window an agent closes pours back into the galaxy", () => {
  const home: WindowId[] = [];
  respond(
    { action: "close", id: "quark:browser" },
    shown(["quark:browser"], [], undefined, home),
    replies,
  );
  expect(home).toEqual(["quark:browser"]);
});

/** What an open's answer waits for, as the window requests ask it. */
function waits(at: WindowsShown) {
  let ready = () => true;
  respond({ action: "open", quark: "browser" }, at, {
    ...replies,
    afterRender: (_reply, isReady) => {
      ready = isReady ?? ready;
    },
  });
  // A quark's UI is settled once it has drawn once more.
  return () => ready() || ready();
}

test("an agent's open answers once its window has formed, and bringing one forward answers at once", async () => {
  let formed = () => {};
  const forming = new Promise<void>((resolve) => {
    formed = resolve;
  });
  const opening = waits(shown([], [], forming));
  expect(opening()).toBe(false);
  formed();
  await forming;
  expect(opening()).toBe(true);
  const forward = waits(shown(["quark:browser"], [], new Promise(() => {})));
  expect(forward()).toBe(true);
});
