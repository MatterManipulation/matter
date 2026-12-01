// @vitest-environment jsdom
// A quark's UI whose request was dropped is asked for again, under an address
// no module map keeps the failure of; one that failed by itself never is.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ARRIVES_WITHIN_MS } from "../src/renderer/ask-again.ts";
import {
  type LoadQuark,
  QuarkContribution,
  QuarkLoader,
  type Runtime,
} from "../src/renderer/quark-runtime.tsx";
import type { QuarkClient, QuarkDescriptor, QuarkUiModule } from "../src/sdk/contracts.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { ONE_SCREEN_VIEWS, oneScreen } from "./one-screen.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
let visibility: DocumentVisibilityState;
/** Each test's quark at an address of its own, as each package's is. */
let nth = 0;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  nth += 1;
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const url = () => `/quarks/code/ui.js?revision=r${nth}`;
const drawn: QuarkUiModule = { default: oneScreen({ View: () => <p>Its window</p> }) };
/** What a browser rejects an import with whose module never arrived: a new one for each ask. */
const dropped = () => new TypeError("Failed to fetch dynamically imported module");

/** A quark's window as Matter's page draws it, each ask for its UI answered by
 * `answer`, and each for its stylesheet by `styled`: whether it arrives, or
 * nothing when it hangs. */
async function windowOf(
  answer: (url: string) => Promise<QuarkUiModule>,
  styled: (address: string) => boolean | undefined = () => true,
) {
  const asked: string[] = [];
  /** When each ask for its UI went. */
  const at: number[] = [];
  const styles: string[] = [];
  const loadQuark: LoadQuark = (address) => {
    asked.push(address);
    at.push(Date.now());
    return answer(address);
  };
  // jsdom asks for no stylesheet: its answer is the link's own event.
  vi.spyOn(HTMLLinkElement.prototype, "href", "set").mockImplementation(function (
    this: HTMLLinkElement,
    address,
  ) {
    this.setAttribute("href", address);
    styles.push(address);
    const arrives = styled(address);
    if (arrives === undefined) return;
    queueMicrotask(() => this.dispatchEvent(new Event(arrives ? "load" : "error")));
  });
  const descriptor: QuarkDescriptor & { rendererUrl: string } = {
    manifest: {
      id: "code",
      title: "Code",
      version: "1",
      kit: "2026.11.30.05",
      icon: "icon.svg",
      description: "Code",
      operations: [],
      window: { width: 400, height: 300 },
      views: ONE_SCREEN_VIEWS,
    },
    installation: "code",
    revision: "r1",
    enabled: true,
    status: "ready",
    run: "none",
    source: { kind: "folder", path: "/code" },
    rendererUrl: url(),
    styleUrls: [`/quarks/code/ui.css?revision=r${nth}`],
  };
  let bridge = desktopBridge();
  let runtime: Runtime | null = null;
  const onRuntime = (_id: string, next: Runtime | null) => {
    runtime = next;
  };
  const draw = () =>
    act(async () =>
      root.render(
        <>
          <QuarkLoader
            descriptor={descriptor}
            bridge={bridge}
            loadQuark={loadQuark}
            onRuntime={onRuntime}
          />
          {runtime && (
            <QuarkContribution
              descriptor={descriptor}
              runtime={runtime}
              client={{} as QuarkClient}
              mode="view"
              window="code-1"
              onRenderError={() => {}}
              onReload={() => {}}
              onShown={() => {}}
              onAskToFix={() => {}}
              away={false}
            />
          )}
        </>,
      ),
    );
  await draw();
  await draw();
  return {
    asked,
    at,
    styles,
    /** Draws what came since. */
    draw,
    /** Waits out every try there is, and draws what came of it. */
    later: async (ms = 60_000) => {
      await act(() => vi.advanceTimersByTimeAsync(ms));
      await draw();
    },
    /** Its computer comes back, over a new bridge. */
    back: async () => {
      bridge = desktopBridge();
      await draw();
      await draw();
    },
    shows: async (next: DocumentVisibilityState) => {
      visibility = next;
      await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
      await draw();
    },
    press: async (name: string) => {
      await act(async () => button(name)?.click());
      await draw();
    },
    phase: () => runtime?.phase,
  };
}
const button = (name: string) =>
  [...container.querySelectorAll("button")].find((each) => each.textContent === name);

test("a UI whose request was dropped shows the wait, never that it couldn't load, until it arrives under a fresh address", async () => {
  // The address that failed keeps failing, as a browser's module map may keep it.
  const window = await windowOf(async (at) => {
    if (at === url()) throw dropped();
    return drawn;
  });
  expect(window.phase()).toBe("loading");
  expect(container.textContent).not.toContain("couldn't load");
  await window.later();
  expect(container.textContent).toBe("Its window");
  expect(window.asked.at(-1)).toBe(`${url()}&again=1`);
  // Loaded, it is never asked for again.
  const asks = window.asked.length;
  await window.back();
  await window.shows("hidden");
  await window.shows("visible");
  await window.later();
  expect(window.asked).toHaveLength(asks);
});

test("a browser that asks for the same address again has the UI from there", async () => {
  let arrives = false;
  const window = await windowOf(async () => {
    if (!arrives) throw dropped();
    return drawn;
  });
  arrives = true;
  await window.later();
  expect(container.textContent).toBe("Its window");
  expect(window.asked).toEqual([url(), url()]);
});

test("asked a few times it couldn't load, and Try again asks at once, beside Ask Matter to fix it", async () => {
  let arrives = false;
  const window = await windowOf(async () => {
    if (!arrives) throw dropped();
    return drawn;
  });
  await window.later();
  expect(container.textContent).toContain("Code couldn't load");
  const few = window.asked.length;
  expect(few).toBe(4);
  await window.later(3_600_000);
  expect(window.asked).toHaveLength(few);
  expect(button("Ask Matter to fix it")).toBeDefined();
  arrives = true;
  await window.press("Try again");
  expect(container.textContent).toBe("Its window");
});

test("a UI that couldn't load is asked for again as its computer comes back and as the page shows, and not while it is hidden", async () => {
  const window = await windowOf(async () => {
    throw dropped();
  });
  await window.later();
  const asks = () => window.asked.length;
  let before = asks();
  await window.back();
  // The wait shows while it is asked for.
  expect(window.phase()).toBe("loading");
  await window.later();
  expect(asks()).toBeGreaterThan(before);
  await window.shows("hidden");
  before = asks();
  await window.back();
  await window.later();
  expect(asks()).toBe(before);
  await window.shows("visible");
  await window.later();
  expect(asks()).toBeGreaterThan(before);
});

test("a UI that failed by itself, as it ran or by what it exports, is told at once or at its first ask again, with no Try again and never another address", async () => {
  // As it ran: every import of it rejects with the one thing it threw.
  const threw = new TypeError("undefined is not a function");
  const ran = await windowOf(() => Promise.reject(threw));
  await ran.later();
  expect(container.textContent).toContain("Code couldn't load");
  expect(button("Try again")).toBeUndefined();
  expect(button("Ask Matter to fix it")).toBeDefined();
  expect(new Set(ran.asked)).toEqual(new Set([url()]));
  await ran.back();
  await ran.later();
  expect(ran.asked).toHaveLength(2);
  await act(async () => root.unmount());
  root = createRoot(container);
  nth += 1;
  // By what it exports: it loaded, and isn't what Matter draws.
  const exported = await windowOf(async () => ({}) as QuarkUiModule);
  expect(container.textContent).toContain("Code couldn't load");
  expect(button("Try again")).toBeUndefined();
  await exported.back();
  await exported.later();
  expect(exported.asked).toEqual([url()]);
});

test.each([
  { jitter: 0, name: "the shortest", waits: [500, 1_000, 2_000] },
  { jitter: 0.999_999, name: "the longest", waits: [1_000, 2_000, 4_000] },
])(
  "each ask of a round is one import, after a wait of its own: $name",
  async ({ jitter, waits }) => {
    vi.spyOn(Math, "random").mockReturnValue(jitter);
    const window = await windowOf(async () => {
      throw dropped();
    });
    await window.later();
    expect(window.at).toHaveLength(4);
    expect(window.at.slice(1).map((time, nth) => time - (window.at[nth] ?? 0))).toEqual(waits);
    // The same address tells whether what arrived failed by itself, and a fresh
    // one gets past a browser that keeps its failure.
    expect(window.asked).toEqual([url(), url(), `${url()}&again=1`, `${url()}&again=1`]);
  },
);

test("a stylesheet refused once holds the window at its wait, and it is drawn once it arrived, never taken down after", async () => {
  const sheet = `/quarks/code/ui.css?revision=r${nth}`;
  const window = await windowOf(
    async () => drawn,
    (address) => address !== sheet,
  );
  expect(window.phase()).toBe("loading");
  expect(container.textContent).not.toContain("Its window");
  await window.later();
  expect(container.textContent).toBe("Its window");
  expect(window.styles).toEqual([sheet, `${sheet}&again=1`]);
  // The code, which arrived, is asked for once.
  expect(window.asked).toEqual([url()]);
  // Drawn with its styles, nothing asks again or takes it down.
  const link = document.head.querySelector(`link[data-matter-quark-style="${sheet}"]`);
  await act(async () => void link?.dispatchEvent(new Event("error")));
  await window.back();
  await window.shows("hidden");
  await window.shows("visible");
  await window.later();
  expect(container.textContent).toBe("Its window");
  expect(window.styles).toHaveLength(2);
});

test("a stylesheet refused for good: its window says it couldn't load, with Try again, and the same triggers ask for it alone", async () => {
  let arrives = false;
  const window = await windowOf(
    async () => drawn,
    () => arrives,
  );
  await window.later();
  expect(window.styles).toHaveLength(4);
  expect(container.textContent).toContain("Code couldn't load");
  expect(container.textContent).not.toContain("Its window");
  await window.later(3_600_000);
  expect(window.styles).toHaveLength(4);
  await window.back();
  expect(window.phase()).toBe("loading");
  await window.later();
  expect(window.styles).toHaveLength(7);
  await window.shows("hidden");
  await window.shows("visible");
  await window.later();
  expect(window.styles).toHaveLength(10);
  expect(window.asked).toEqual([url()]);
  arrives = true;
  await window.press("Try again");
  expect(container.textContent).toBe("Its window");
});

test("a UI that failed by itself stays told so while its stylesheet is refused", async () => {
  const window = await windowOf(
    () => Promise.reject(new SyntaxError("Unexpected token")),
    () => false,
  );
  await window.later();
  expect(container.textContent).toContain("Code couldn't load");
  expect(button("Try again")).toBeUndefined();
  expect(window.styles).toHaveLength(1);
});

/** A request that hangs, until its test has it answer. */
function hanging() {
  let arrive: (module: QuarkUiModule) => void = () => {};
  let refuse: (cause: unknown) => void = () => {};
  const module = new Promise<QuarkUiModule>((resolve, reject) => {
    arrive = resolve;
    refuse = reject;
  });
  return { module, arrive, refuse };
}
/** Past every try of a round whose asks all hang. */
const ROUND_MS = 4 * ARRIVES_WITHIN_MS + 7_000;
const sheets = () =>
  document.head.querySelectorAll<HTMLLinkElement>("link[data-matter-quark-style]");
const second: QuarkUiModule = { default: oneScreen({ View: () => <p>Its other copy</p> }) };

test("a UI whose request hangs is left its time, then asked for at an address of its own", async () => {
  const window = await windowOf(async (at) => (at === url() ? hanging().module : drawn));
  await window.later(ARRIVES_WITHIN_MS - 1);
  expect(window.asked).toEqual([url()]);
  expect(window.phase()).toBe("loading");
  await window.later(1_001);
  expect(container.textContent).toBe("Its window");
  expect(window.asked).toEqual([url(), `${url()}&again=1`]);
});

test("a UI that hangs for good ends as one refused does, each ask at an address of its own", async () => {
  const window = await windowOf(() => hanging().module);
  await window.later(ROUND_MS);
  expect(container.textContent).toContain("Code couldn't load");
  expect(window.asked).toEqual([url(), ...[1, 2, 3].map((each) => `${url()}&again=${each}`)]);
  await window.later(3_600_000);
  expect(window.asked).toHaveLength(4);
  await window.press("Try again");
  expect(window.phase()).toBe("loading");
  expect(window.asked).toHaveLength(5);
});

test("a stylesheet that hangs is asked for again, and for good it ends as one refused does", async () => {
  const sheet = `/quarks/code/ui.css?revision=r${nth}`;
  let arrives = false;
  const window = await windowOf(
    async () => drawn,
    () => (arrives ? true : undefined),
  );
  await window.later(ARRIVES_WITHIN_MS - 1);
  expect(window.styles).toEqual([sheet]);
  await window.later(ROUND_MS);
  expect(window.styles).toEqual([sheet, ...[1, 2, 3].map((each) => `${sheet}&again=${each}`)]);
  expect(container.textContent).toContain("Code couldn't load");
  arrives = true;
  await window.press("Try again");
  expect(container.textContent).toBe("Its window");
  // What hung before it is gone.
  expect([...sheets()].map((each) => each.getAttribute("href"))).toEqual([`${sheet}&again=4`]);
});

test.each([
  { when: "while the next ask is under way", wait: ARRIVES_WITHIN_MS + 1_001 },
  { when: "after the window said it couldn't load", wait: ROUND_MS },
])(
  "a UI that arrives late, $when, is drawn, and nothing more is asked for or drawn",
  async ({ wait }) => {
    const first = hanging();
    const next = hanging();
    const window = await windowOf((at) => (at === url() ? first.module : next.module));
    await window.later(wait);
    const asks = window.asked.length;
    expect(asks).toBeGreaterThan(1);
    await act(async () => first.arrive(drawn));
    await window.draw();
    expect(container.textContent).toBe("Its window");
    await act(async () => next.arrive(second));
    await window.later(3_600_000);
    await window.back();
    await window.shows("visible");
    await window.later();
    expect(container.textContent).toBe("Its window");
    expect(window.asked).toHaveLength(asks);
    // What loads it next has that very module.
    await act(async () => root.unmount());
    root = createRoot(container);
    const again = await windowOf(async (at) => (at === url() ? drawn : second));
    expect(again.asked).toEqual([url()]);
    expect(container.textContent).toBe("Its window");
  },
);

test.each([
  { when: "while the next ask is under way", wait: ARRIVES_WITHIN_MS + 1_001 },
  { when: "after the window said it couldn't load", wait: ROUND_MS },
])(
  "a stylesheet that arrives late, $when, is the one kept, and nothing more is asked for",
  async ({ wait }) => {
    const window = await windowOf(
      async () => drawn,
      () => undefined,
    );
    await window.later(wait);
    const asks = window.styles.length;
    expect(asks).toBeGreaterThan(1);
    const [first, next] = sheets();
    await act(async () => void first?.dispatchEvent(new Event("load")));
    await window.draw();
    expect(container.textContent).toBe("Its window");
    expect([...sheets()]).toEqual([first]);
    await act(async () => void next?.dispatchEvent(new Event("load")));
    await window.later(3_600_000);
    expect([...sheets()]).toEqual([first]);
    expect(window.styles).toHaveLength(asks);
    expect(container.textContent).toBe("Its window");
  },
);

test("a UI that arrives late and failed by itself is told so, and asked for no more", async () => {
  const first = hanging();
  const window = await windowOf((at) => (at === url() ? first.module : hanging().module));
  await window.later(ARRIVES_WITHIN_MS + 1_001);
  expect(window.asked).toHaveLength(2);
  await act(async () => first.refuse(new SyntaxError("Unexpected token")));
  await window.draw();
  expect(container.textContent).toContain("Code couldn't load");
  expect(button("Try again")).toBeUndefined();
  await window.later(3_600_000);
  expect(window.asked).toHaveLength(2);
});
