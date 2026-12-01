// @vitest-environment jsdom
// The mark under a finger rests at rest: a phone's page spends no frames on
// it until an agent works or something waits. Whether a finger holds the
// page is the page's to say (`finger`, from its one reading of the pointer),
// never the mark's own second reading.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { commandKey } from "../src/renderer/command-key.ts";
import { rowMark } from "../src/renderer/mark-place.ts";
import { Nucleus } from "../src/renderer/Nucleus.tsx";
import { MARK_SIZE } from "../src/sdk/appearance.ts";
import { DUSK } from "./phone-fixture.ts";

/** How many times the mark started moving: each run of frames it asked for. */
const moving = vi.hoisted(() => ({ runs: 0 }));
vi.mock("../src/renderer/clock.ts", async (original) => {
  const clock = await original<typeof import("../src/renderer/clock.ts")>();
  return {
    ...clock,
    onFrames: (fps: number, listener: () => void) => {
      moving.runs += 1;
      return clock.onFrames(fps, listener);
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

let container: HTMLDivElement;
let root: Root;
/** Every media query asked, each answered no: a mouse, motion welcome. */
let asked: string[];
beforeEach(() => {
  moving.runs = 0;
  asked = [];
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => {
      asked.push(query);
      return { matches: false, media: query, addEventListener() {}, removeEventListener() {} };
    },
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  Reflect.deleteProperty(window, "matchMedia");
});

const draw = (finger: boolean, working = false) =>
  act(async () =>
    root.render(
      <Nucleus
        fills={false}
        finger={finger}
        palette={DUSK.palette}
        label="Matter"
        working={working}
        waiting={false}
        notified={false}
        trouble={undefined}
        place={rowMark(0, MARK_SIZE.min, false)}
        command={commandKey("linux")}
        dictation={undefined}
        voice={() => 0}
      >
        {() => null}
      </Nucleus>,
    ),
  );

test("under a finger the mark at rest asks for no frames; working, it moves", async () => {
  await draw(true);
  expect(moving.runs).toBe(0);
  await draw(true, true);
  expect(moving.runs).toBe(1);
});

test("with a mouse the mark moves at rest, as ever", async () => {
  await draw(false);
  expect(moving.runs).toBe(1);
});

test("the mark reads no pointer of its own: the page's finger says it", async () => {
  await draw(true);
  expect(asked).not.toContain("(pointer: coarse)");
});
