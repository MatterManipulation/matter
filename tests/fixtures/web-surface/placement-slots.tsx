// Two windows over the real engine, and what a scenario measures of it in the
// page: placement.ts and main.ts drive these and check them against the guest.
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { WINDOW_ARRIVAL } from "../../../src/renderer/pour.ts";
import { WINDOW_FLIGHT } from "../../../src/renderer/WindowMotion.tsx";
import type { WindowId } from "../../../src/renderer/window-area.ts";
import { WebSurface } from "../../../src/sdk/web-surface.tsx";
import { FixtureWindow, HANDLE, Pages } from "./pages.tsx";

const style = document.createElement("style");
style.textContent = `*{box-sizing:border-box} body{margin:0;background:#101820}.matter-workspace{position:fixed;inset:0}
.floating-window{transition:none}
.clip{position:absolute;left:20px;top:40px;right:30px;bottom:30px;overflow:hidden}.slot{width:100%;height:100%}.banner{height:0}
.slide{transition:transform 200ms linear}
:root{--matter-window:#202428;--matter-text:#eee;--matter-text-strong:#fff;--matter-shadow-color:#000;--matter-glass-density:60%;--matter-glass-blur:12px;--matter-glass-saturation:1;--matter-glass-brightness:1}`;
document.head.append(style);

const FIRST = "settings" as WindowId;
const SECOND = "marketplace" as WindowId;
interface State {
  /** Where the first window is, as its host lays it out. */
  x: number;
  banner: number;
  /** Which windows draw the page. */
  first: boolean;
  second: boolean;
  /** The first window only keeps the page drawn, out of sight. */
  outOfSight: boolean;
  /** The second window only keeps it drawn, out of sight, as a holder's preview. */
  secondOutOfSight: boolean;
  /** The second window's place draws a control of its own beside the page, which goes with it. */
  paneBar: boolean;
  /** The first window is the one in front. */
  front: boolean;
  /** The first window's place draws a control over the page. */
  child: boolean;
  words: string;
  /** Counts the host's layouts that move no window. */
  layouts: number;
}
let state: State = {
  x: 40,
  banner: 16,
  first: true,
  second: false,
  outOfSight: false,
  secondOutOfSight: false,
  paneBar: false,
  front: false,
  child: false,
  words: "",
  layouts: 0,
};
let update: (next: Partial<State>) => void;
function Fixture() {
  const [value, set] = useState(state);
  update = (next) => {
    state = { ...state, ...next };
    flushSync(() => set(state));
  };
  // As the host stacks them: the window in front in the band above the other's.
  const [first, second] = value.front ? [103, 100] : [100, 103];
  return (
    <div className="matter-workspace">
      <Pages
        windows={[
          { id: FIRST, title: "First window", band: first },
          { id: SECOND, title: "Second window", band: second },
        ]}
        layout={[value.x, value.layouts]}
      >
        <FixtureWindow
          id={FIRST}
          title="First window"
          band={first}
          box={{ left: value.x, top: 60, width: 500, height: 400 }}
        >
          <input id="address" aria-label="Address" />
          <div className="clip">
            <div className="banner" style={{ height: value.banner }} />
            {value.first && (
              <WebSurface
                className="slot"
                handle={HANDLE}
                label="Live page"
                outOfSight={value.outOfSight}
              >
                {value.child && (
                  <button id="find" type="button">
                    Find
                  </button>
                )}
              </WebSurface>
            )}
          </div>
          <button id="after" type="button">
            After
          </button>
        </FixtureWindow>
        <FixtureWindow
          id={SECOND}
          title="Second window"
          band={second}
          box={{ left: 580, top: 80, width: 400, height: 320 }}
        >
          {value.second && value.paneBar && <input id="pane-bar" aria-label="Pane's address" />}
          <div className="clip">
            {value.second && (
              <WebSurface
                className="slot"
                handle={HANDLE}
                label="Live page"
                outOfSight={value.secondOutOfSight}
              />
            )}
          </div>
          <button id="other" type="button">
            Other window
          </button>
        </FixtureWindow>
        <p id="stream">{value.words}</p>
      </Pages>
    </div>
  );
}
flushSync(() => createRoot(document.getElementById("root") as HTMLElement).render(<Fixture />));

// What the engine does: frames it asks for, slot boxes it reads, frame styles it writes.
const raf = window.requestAnimationFrame.bind(window);
const counts = { frames: 0, writes: 0, reads: 0 };
const box = HTMLElement.prototype.getBoundingClientRect;
HTMLElement.prototype.getBoundingClientRect = function () {
  if (this.matches(".matter-web-surface")) counts.reads++;
  return box.call(this);
};
window.requestAnimationFrame = (callback) => {
  counts.frames++;
  return raf(callback);
};
new MutationObserver((records) => {
  counts.writes += records.filter(
    (record) => record.target instanceof Element && record.target.matches(".matter-web-page"),
  ).length;
}).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["style"] });

const frames = (count: number) =>
  new Promise<void>((done) => {
    const next = () => (--count <= 0 ? done() : raf(next));
    raf(next);
  });
const one = <T extends Element = HTMLElement>(selector: string) => {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`No ${selector}`);
  return found;
};
/** The slot showing the page: the one place that draws no "Shown in…". */
const showing = () => {
  const slot = [...document.querySelectorAll<HTMLElement>(".matter-web-surface")].find(
    (each) => each.children.length === 0,
  );
  if (!slot) throw new Error("No place shows the page");
  return slot;
};
const page = () => one(".matter-web-page");
const parked = () => Number.parseFloat(page().style.left) < -1000;
/** How far the page's frame is from its slot, in px, on its worst edge. */
const error = () => {
  const a = box.call(showing());
  const b = box.call(page());
  return Math.max(
    Math.abs(a.x - b.x),
    Math.abs(a.y - b.y),
    Math.abs(a.width - b.width),
    Math.abs(a.height - b.height),
  );
};
/** The error now, in the same task as a change, then after each of `count` frames. */
const sampled = async (count: number) => {
  const errors = [error()];
  for (let at = 0; at < count; at++) {
    await frames(1);
    errors.push(error());
  }
  return errors;
};
/** What the engine does over `work`, once what came before has settled. */
const counted = async (work: () => Promise<unknown>) => {
  await frames(4);
  counts.frames = counts.writes = counts.reads = 0;
  await work();
  return { ...counts };
};
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** Restores what a scenario changed by hand, so each starts from the same page. */
const restoring = async <T,>(elements: HTMLElement[], work: () => Promise<T>) => {
  const saved = elements.map((element) => element.style.cssText);
  try {
    return await work();
  } finally {
    elements.forEach((element, at) => {
      element.style.cssText = saved[at] ?? "";
    });
    await frames(4);
  }
};
/** The page's crop, from its top, clockwise. */
const cropped = () => {
  const written =
    page()
      .style.clipPath.match(/inset\(([^)]*?)(?: round|\))/)?.[1]
      ?.split(" ") ?? [];
  // CSS writes equal sides once.
  return [0, 1, 2, 3].map((at) =>
    Number.parseFloat(written[at] ?? written[at - 2] ?? written[0] ?? "NaN"),
  );
};
/** Presses that reached Matter's own page, by what they landed on. */
const presses: string[] = [];
document.addEventListener("mousedown", ({ target }) => {
  if (target instanceof Element) presses.push(target.id || target.className);
});
/** How far the page's crop is from what `clip` leaves of the slot in view. */
const cropError = (clip: HTMLElement) => {
  const slot = box.call(showing());
  const outer = box.call(clip);
  const left = outer.left + clip.clientLeft;
  const top = outer.top + clip.clientTop;
  const expected = [
    Math.max(0, top - slot.top),
    Math.max(0, slot.right - left - clip.clientWidth),
    Math.max(0, slot.bottom - top - clip.clientHeight),
    Math.max(0, left - slot.left),
  ];
  const sides = cropped();
  return Math.max(...expected.map((side, at) => Math.abs(side - (sides[at] ?? Number.NaN))));
};

Object.assign(window, {
  fixture: {
    update: (next: Partial<State>) => update(next),
    frames,
    slot: () => {
      const { x, y, width, height } = box.call(showing());
      return { x, y, width, height };
    },
    presses: () => [...presses],
    /** The windows overlap: what draws at a point of the page the second
     * window lies over, with the second in front and then the first. */
    stack: async () => {
      const before = state.x;
      update({ x: 300 });
      await frames(2);
      const drawn = () => {
        const top = document.elementFromPoint(650, 250);
        return top?.tagName === "WEBVIEW"
          ? "the page"
          : top?.closest("[data-window-id]")?.getAttribute("data-window-id");
      };
      const behind = drawn();
      update({ front: true });
      await frames(2);
      const inFront = drawn();
      update({ front: false, x: before });
      await frames(4);
      return { behind, inFront };
    },
    /** An ancestor of the place turns inert, as a layout's main area does under
     * a panel: what is at the place's middle then, to the pointer. */
    reach: async (inert: boolean) => {
      one(`#${FIRST} .clip`).inert = inert;
      await frames(2);
      const at = box.call(showing());
      return document.elementFromPoint(at.x + 100, at.y + 100)?.tagName;
    },
    /** An ancestor cuts its content by a clip-path, as a panel lying over a
     * layout's main area cuts it: nothing resizes, moves or scrolls. */
    cut: () =>
      restoring([one(`#${FIRST} .clip`)], async () => {
        const clip = one(`#${FIRST} .clip`);
        await frames(4);
        clip.style.clipPath = "inset(0px 0px 0px 120px)";
        await frames(2);
        const cut = cropped()[3];
        clip.style.clipPath = "";
        await frames(2);
        return { cut, back: cropped()[3] };
      }),
    /** Nothing asked, read or written at rest, under a clip. */
    idle: () => counted(() => wait(500)),
    /** A layout of the host's that moves nothing writes nothing and asks for no frame. */
    still: () =>
      counted(async () => {
        update({ layouts: state.layouts + 1 });
        await frames(2);
      }),
    /** A box around the slot scrolls, the slot larger than the box on both
     * sides, so the same share of it stays in view. */
    scrolled: () =>
      restoring([one(`#${FIRST} .clip`), showing()], async () => {
        update({ banner: 0 });
        const clip = one(`#${FIRST} .clip`);
        clip.style.overflow = "auto";
        showing().style.cssText = "flex:none;width:100%;height:900px";
        await frames(6);
        clip.scrollTop = 60;
        await frames(2);
        return { scrolled: clip.scrollTop, error: error() };
      }),
    /** A hundred words streamed elsewhere in the page place nothing. */
    stream: () =>
      counted(async () => {
        for (let at = 1; at <= 20; at++) {
          update({ words: Array.from({ length: at * 5 }, () => "word").join(" ") });
          await frames(1);
        }
        await frames(2);
      }),
    /** The host drags the window: the page is there in the same task. */
    drag: async () => {
      const errors = [];
      for (let at = 0; at < 12; at++) {
        update({ x: 40 + at * 3 });
        errors.push(error());
        await frames(1);
      }
      return errors;
    },
    /** The window's content pushes the slot down without resizing it. */
    banner: () => {
      update({ banner: 48 });
      return sampled(2);
    },
    /** A window's own motion: the page waits it out and shows as it ends. */
    motion: async (name: "flight" | "arrival") => {
      const animation = one(`#${FIRST}`).animate(
        name === "flight"
          ? [
              { transform: "translate(20px, 10px) scale(0.5)", opacity: 0.15 },
              { transform: "none" },
            ]
          : WINDOW_ARRIVAL.keyframes,
        { duration: 1_000_000, id: name === "flight" ? WINDOW_FLIGHT : WINDOW_ARRIVAL.id },
      );
      // The host starts it in the layout that brings the window back.
      update({ layouts: state.layouts + 1 });
      await frames(2);
      const during = parked();
      animation.finish();
      await frames(2);
      return { during, after: { parked: parked(), error: error() } };
    },
    /** Its window's pages on their way (`SidebarLayout` in the hand). */
    pages: async () => {
      const around = one(`#${FIRST} .clip`);
      around.dataset.pageMoving = "";
      await frames(2);
      const during = parked();
      delete around.dataset.pageMoving;
      await frames(2);
      return { during, after: { parked: parked(), error: error() } };
    },
    /** An ancestor slides by a transform, which lays nothing out. */
    slide: () =>
      restoring([one(`#${FIRST} .clip`)], async () => {
        const clip = one(`#${FIRST} .clip`);
        clip.classList.add("slide");
        await frames(2);
        clip.style.transform = "translateX(60px)";
        const during = await sampled(8);
        await wait(300);
        clip.classList.remove("slide");
        return { during, after: error() };
      }),
    /** An animation that never ends on an ancestor, moving nothing. */
    decorative: () =>
      restoring([one(`#${FIRST} .clip`)], async () => {
        const animation = one(`#${FIRST} .clip`).animate([{ opacity: 1 }, { opacity: 0.9 }], {
          duration: 1000,
          iterations: Number.POSITIVE_INFINITY,
        });
        // A layout of the host's places the page while it runs.
        update({ layouts: state.layouts + 1 });
        try {
          return {
            running: animation.playState === "running",
            ...(await counted(() => frames(8))),
          };
        } finally {
          animation.cancel();
        }
      }),
    /** A slot its quark's script moves, without a resize or a layout of the host's. */
    scripted: () =>
      restoring([showing()], async () => {
        const results = [];
        for (const position of ["relative", "absolute", "fixed"]) {
          showing().style.cssText = `position:${position};flex:none;width:100px;height:100px;left:60px;top:60px`;
          await frames(6);
          showing().style.top = "80px";
          results.push({ position, errors: await sampled(2) });
        }
        return results;
      }),
    /** A slot only part in view moves: the share in view it was watched at is stale. */
    clipped: () =>
      restoring([one(`#${FIRST} .clip`), showing()], async () => {
        update({ banner: 0 });
        one(`#${FIRST} .clip`).style.cssText =
          "width:200px;height:200px;right:auto;bottom:auto;overflow:hidden";
        showing().style.cssText = "position:absolute;width:100px;height:100px;left:150px;top:20px";
        await frames(6);
        showing().style.top = "40px";
        return sampled(2);
      }),
    /** A slot wholly clipped away moves back into view, with no scroll and no resize. */
    reenter: () =>
      restoring([one(`#${FIRST} .clip`), showing()], async () => {
        update({ banner: 0 });
        const clip = one(`#${FIRST} .clip`);
        clip.style.cssText = "width:200px;height:200px;right:auto;bottom:auto;overflow:hidden";
        showing().style.cssText = "position:absolute;width:100px;height:100px;left:20px;top:250px";
        await frames(6);
        showing().style.top = "160px";
        await frames(3);
        return { place: error(), crop: cropError(clip) };
      }),
    /** What clips the slot grows and shrinks around it while the slot stays. */
    crop: () =>
      restoring([one(`#${FIRST} .clip`), showing()], async () => {
        update({ banner: 0 });
        const clip = one(`#${FIRST} .clip`);
        const after = async (change: () => void) => {
          await frames(4);
          change();
          await frames(2);
          return { place: error(), crop: cropError(clip) };
        };
        clip.style.cssText = "width:200px;height:200px;right:auto;bottom:auto;overflow:hidden";
        showing().style.cssText = "flex:none;width:300px;height:300px;margin:-50px 0 0 -50px";
        const before = await after(() => {});
        const grown = await after(() => {
          clip.style.width = "240px";
          clip.style.height = "220px";
        });
        const rest = await counted(() => wait(300));
        const gone = await after(() => {
          clip.style.height = "0px";
        });
        const back = await after(() => {
          clip.style.height = "220px";
        });
        return { before, grown, rest, gone, back };
      }),
  },
});
