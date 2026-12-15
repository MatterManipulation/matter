// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { clampWords, MarketplaceWindow } from "../src/renderer/MarketplaceWindow.tsx";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import type { DesktopBridge, QuarksSnapshot } from "../src/sdk/desktop.ts";
import type { MarketplacesSnapshot, MarketplaceView } from "../src/sdk/marketplace.ts";
import { desktopBridge, refused } from "./bridge-fixture.ts";
import {
  entry,
  installed,
  marketplace,
  review,
  source,
  url,
} from "./marketplace-window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function fixture(markets: MarketplaceView[] = [marketplace]) {
  let state: MarketplacesSnapshot = { marketplaces: markets };
  let quarks: QuarksSnapshot = { installed: [], building: [], failed: [] };
  let showMarkets = (_: MarketplacesSnapshot) => {};
  let showQuarks = (_: QuarksSnapshot) => {};
  const bridge = desktopBridge();
  bridge.marketplaces = {
    ...bridge.marketplaces,
    snapshot: async () => state,
    subscribe: (show) => {
      showMarkets = show;
      return () => {};
    },
    page: async () => ({ ok: true, page: { screenshots: [] } }),
  };
  bridge.quarks = {
    ...bridge.quarks,
    snapshot: async () => quarks,
    subscribe: (show) => {
      showQuarks = show;
      return () => {};
    },
  };
  return {
    bridge,
    markets(next: MarketplacesSnapshot) {
      state = next;
      showMarkets(next);
    },
    quarks(next: QuarksSnapshot) {
      quarks = next;
      showQuarks(next);
    },
  };
}
function Harness({ bridge }: { bridge: DesktopBridge }) {
  const [draft, setDraft] = useState("");
  const [opened, setOpened] = useState("");
  return (
    <ShellAtoms bridge={bridge}>
      <MarketplaceWindow
        marketplaces={bridge.marketplaces}
        quarks={bridge.quarks}
        platform={bridge.platform}
        onAsk={setDraft}
        onOpen={setOpened}
        openExternal={setDraft}
      />
      <output aria-label="Conversation draft">{draft}</output>
      <output aria-label="Opened quark">{opened}</output>
    </ShellAtoms>
  );
}
const button = (name: string) =>
  [...document.body.querySelectorAll("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent) === name,
  );
async function click(name: string) {
  const found = button(name);
  if (!found) throw new Error(`No button ${name}`);
  await act(async () => found.click());
}
const status = () =>
  [...container.querySelectorAll('[role="status"]')].map((each) => each.textContent).join(" ");
const alert = () =>
  [...document.body.querySelectorAll('[role="alert"]')].map((each) => each.textContent).join(" ");
const output = (name: string) =>
  [...container.querySelectorAll("output")].find((each) => each.getAttribute("aria-label") === name)
    ?.textContent;
const render = async (bridge: DesktopBridge) =>
  act(async () => root.render(<Harness bridge={bridge} />));

test("opening reads unread marketplaces, shows the wait, and a late initial snapshot cannot undo the read", async () => {
  const f = fixture();
  const initial = deferred<MarketplacesSnapshot>();
  f.bridge.marketplaces.snapshot = () => initial.promise;
  f.bridge.marketplaces.read = () => {
    f.markets({ marketplaces: [{ ...marketplace, read: { state: "reading" } }] });
    return new Promise(() => {});
  };
  await render(f.bridge);
  expect(status()).not.toBe("");
  expect(button("Install PDF")).toBeUndefined();
  await act(async () => f.markets({ marketplaces: [marketplace] }));
  expect(button("Install PDF")?.disabled).toBe(false);
  await act(async () => initial.resolve({ marketplaces: [] }));
  expect(button("Install PDF")?.disabled).toBe(false);
});

for (const code of [
  "QUARK_ARCHIVE_MISMATCH",
  "MARKETPLACE_UNTRUSTED",
  "MARKETPLACE_KEY_NOT_SET",
  "MARKETPLACE_NEEDS_NEWER_MATTER",
  "MARKETPLACE_LISTING_OLDER",
])
  test(`what Matter's marketplace refuses (${code}) says so with nothing for the agent to fix`, async () => {
    const f = fixture([
      {
        ...marketplace,
        read: { state: "failed", problem: { code, message: `Fixture: ${code}` } },
      },
    ]);
    await render(f.bridge);
    expect(alert()).toContain(`Fixture: ${code}`);
    expect(button("Ask Matter to fix it")).toBeUndefined();
  });

test("Install… shows its wait, opens the review, whose agent review keeps it open, and only accepting installs", async () => {
  const f = fixture();
  const preparing = deferred<Awaited<ReturnType<DesktopBridge["marketplaces"]["prepare"]>>>();
  f.bridge.marketplaces.prepare = (asked) =>
    JSON.stringify(asked) === JSON.stringify(source)
      ? preparing.promise
      : Promise.resolve({ ok: false, problem: { message: "Wrong source" } });
  const accepting = deferred<Awaited<ReturnType<DesktopBridge["quarks"]["accept"]>>>();
  f.bridge.quarks.accept = (id) =>
    id === review.id
      ? accepting.promise
      : Promise.resolve({ ok: false, problem: { message: "Wrong review" } });
  await render(f.bridge);
  await click("Install PDF");
  expect(status()).toContain("Preparing");
  await act(async () => preparing.resolve({ ok: true, review }));
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain(url);
  await click("Ask Matter to check the code");
  expect(output("Conversation draft")).toContain(review.folder);
  expect(output("Conversation draft")).toContain(url);
  expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
  expect(button("Open PDF")).toBeUndefined();
  await click("Install");
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  expect(status()).toContain("PDF");
  await act(async () => {
    f.quarks({ installed: [installed], building: [], failed: [] });
    accepting.resolve({ ok: true, quarks: { installed: [installed], building: [], failed: [] } });
  });
  await click("Open PDF");
  expect(output("Opened quark")).toBe("pdf");
  expect(button("Install PDF")).toBeUndefined();
});

test("a page shows only its own answer after navigation, and renders README links as the conversation does", async () => {
  const notes = {
    ...entry,
    folder: "notes",
    quark: { ...entry.quark, id: "notes", title: "Notes" },
  };
  const f = fixture([{ ...marketplace, read: { state: "read", quarks: [entry, notes] } }]);
  const first = deferred<Awaited<ReturnType<DesktopBridge["marketplaces"]["page"]>>>();
  f.bridge.marketplaces.page = async (_, folder) =>
    folder === "pdf"
      ? first.promise
      : {
          ok: true,
          page: {
            screenshots: ["data:image/png;base64,AA=="],
            readme:
              "# Notes guide\n\n[Help](https://example.org/help)\n\n![Remote](https://example.org/pixel.png)",
          },
        };
  await render(f.bridge);
  await click("About PDF");
  expect(status()).not.toBe("");
  await click("Back to quarks");
  await click("About Notes");
  await act(async () =>
    first.resolve({ ok: true, page: { screenshots: [], readme: "# Old PDF page" } }),
  );
  expect(container.textContent).toContain("Notes guide");
  expect(container.textContent).not.toContain("Old PDF page");
  const images = [...container.querySelectorAll("img")];
  expect(images.map((image) => image.src)).toEqual([
    "data:image/png;base64,AA==",
    "https://example.org/pixel.png",
  ]);
  const help = [...container.querySelectorAll("a")].find((link) => link.textContent === "Help");
  await act(async () => help?.click());
  expect(output("Conversation draft")).toBe("https://example.org/help");
});

test("a quark's page drops HTML headers, relative pictures and its own h1 from the README", async () => {
  const f = fixture();
  f.bridge.marketplaces.page = async () => ({
    ok: true,
    page: {
      screenshots: [],
      readme: [
        '<p align="center"><img src=".github/readme/icon.svg" width="64"></p>',
        '<h1 align="center">PDF</h1>',
        "",
        "# PDF",
        "",
        "Press <kbd>Enter</kbd> to review.",
        "",
        "![Shot](screenshots/1.png)",
        "",
        "![Remote](https://example.org/pixel.png)",
      ].join("\n"),
    },
  });
  await render(f.bridge);
  await click("About PDF");
  const prose = container.querySelector('article[aria-label="About PDF"]');
  expect(prose?.textContent).toContain("Press Enter to review.");
  expect(prose?.textContent).not.toContain("<p");
  expect(prose?.textContent).not.toContain("<kbd>");
  expect(prose?.textContent).not.toContain("screenshots/1.png");
  expect(prose?.querySelector("h1")).toBeNull();
  expect([...(prose?.querySelectorAll("img") ?? [])].map((img) => img.src)).toEqual([
    "https://example.org/pixel.png",
  ]);
});

test.each(["snapshot", "read"] as const)(
  "a refused %s is visible instead of an empty list or an endless wait",
  async (method) => {
    const f = fixture([{ ...marketplace, read: { state: "unread" } }]);
    f.bridge.marketplaces[method] = async () => {
      throw refused("Fixture bridge refused");
    };
    await render(f.bridge);
    expect(alert()).toContain("Fixture bridge refused");
    expect(button("Install PDF")).toBeUndefined();
    expect(status()).toBe("");
    if (method === "read") {
      f.bridge.marketplaces.read = async () => {
        f.markets({ marketplaces: [marketplace] });
      };
      await click("Reload Team");
      expect(alert()).toBe("");
      expect(button("Install PDF")?.disabled).toBe(false);
    }
  },
);

test("reloading hides the old list at once and a failed read never restores it", async () => {
  const f = fixture();
  const reloading = deferred<void>();
  f.bridge.marketplaces.read = (options) =>
    options?.url === url && options.again ? reloading.promise : Promise.resolve();
  await render(f.bridge);
  await click("Reload Team");
  expect(button("About PDF")).toBeUndefined();
  expect(status()).not.toBe("");
  await act(async () => {
    f.markets({
      marketplaces: [
        {
          ...marketplace,
          read: {
            state: "failed",
            problem: { code: "GIT_REPO_NOT_FOUND", message: "Fixture repository gone" },
          },
        },
      ],
    });
    reloading.resolve();
  });
  expect(alert()).toContain("Fixture repository gone");
  expect(button("About PDF")).toBeUndefined();
  expect(button("Reload Team")?.disabled).toBe(false);
  await act(async () => f.markets({ marketplaces: [marketplace] }));
  f.bridge.marketplaces.read = async () => {
    throw new Error("Fixture reload refused");
  };
  await click("Reload Team");
  // The request never reached main: it says so, and the list as last read stays.
  expect(alert()).toContain("Fixture reload refused");
  expect(button("About PDF")).toBeDefined();
});

test("an update's cancelled review is discarded, and a failed install can be reviewed again", async () => {
  const f = fixture();
  // Installed from an older version of the folder the marketplace lists now.
  if (installed.source.kind !== "git") throw new Error("The fixture installs from Git");
  f.quarks({
    installed: [{ ...installed, source: { ...installed.source, tree: "c".repeat(40) } }],
    building: [],
    failed: [],
  });
  let active: string | undefined;
  f.bridge.marketplaces.prepare = async () => {
    if (active) return { ok: false, problem: { message: "Previous review still open" } };
    active = review.id;
    return { ok: true, review: { ...review, kind: "update" } };
  };
  f.bridge.quarks.discard = async (id) => {
    if (active === id) active = undefined;
  };
  f.bridge.quarks.accept = async (id) => {
    if (active === id) active = undefined;
    return { ok: false, problem: { code: "BUILD_FAILED", message: "Fixture build failed" } };
  };
  await render(f.bridge);
  expect(button("Install PDF")).toBeUndefined();
  await click("Update PDF");
  await click("Cancel");
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  await click("Update PDF");
  await click("Update");
  expect(alert()).toContain("Fixture build failed");
  await click("Update PDF");
  expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
});

test("a listed quark offers Install only once the installed quarks are known", async () => {
  const f = fixture();
  const probing = deferred<QuarksSnapshot>();
  f.bridge.quarks.snapshot = () => probing.promise;
  await render(f.bridge);
  expect(button("Install PDF")).toBeUndefined();
  expect(status()).not.toBe("");
  await act(async () => probing.resolve({ installed: [], building: [], failed: [] }));
  expect(button("Install PDF")?.disabled).toBe(false);
});

test("a failed review cancellation remains visible and retryable before another install", async () => {
  const f = fixture();
  let active = false;
  f.bridge.marketplaces.prepare = async () => {
    if (active) return { ok: false, problem: { message: "Previous review is active" } };
    active = true;
    return { ok: true, review };
  };
  f.bridge.quarks.discard = async () => {
    throw new Error("Fixture cancellation refused");
  };
  await render(f.bridge);
  await click("Install PDF");
  await click("Cancel");
  expect(alert()).toContain("Fixture cancellation refused");
  expect(button("Install PDF")?.disabled).toBe(true);
  f.bridge.quarks.discard = async (id) => {
    if (id === review.id) active = false;
  };
  await click("Try again");
  await click("Install PDF");
  expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
});

test("a completed removal preserves a marketplace selected while it was pending", async () => {
  const other: MarketplaceView = {
    ...marketplace,
    url: "https://example.org/other.git",
    name: "Friends",
    read: { state: "read", quarks: [] },
  };
  const f = fixture([marketplace, other]);
  const removal = deferred<Awaited<ReturnType<DesktopBridge["marketplaces"]["remove"]>>>();
  f.bridge.marketplaces.remove = () => removal.promise;
  await render(f.bridge);
  await click("Team");
  await click("Remove Team");
  await click("Friends");
  await act(async () => removal.resolve({ ok: true, marketplaces: { marketplaces: [other] } }));
  // A subsequent push adds another market. The filter must still be Friends.
  await act(async () =>
    f.markets({
      marketplaces: [other, { ...marketplace, url: "https://example.org/new.git", name: "New" }],
    }),
  );
  expect(button("About PDF")).toBeUndefined();
  expect(button("Reload Friends")).toBeDefined();
});

test("an installed quark whose listed version needs a newer kit keeps Open and says its update needs a newer Matter", async () => {
  if (installed.source.kind !== "git") throw new Error("The fixture installs from Git");
  const listed = { ...entry, quark: { ...entry.quark, kit: "2999.01.01.00" } };
  const f = fixture([
    { ...marketplace, read: { state: "read", commit: "c".repeat(40), quarks: [listed] } },
  ]);
  f.quarks({
    installed: [{ ...installed, source: { ...installed.source, tree: "c".repeat(40) } }],
    building: [],
    failed: [],
  });
  await render(f.bridge);
  expect(document.body.textContent).toContain("Update needs a newer Matter");
  expect(button("Open PDF")).toBeDefined();
  expect(button("Update PDF")).toBeUndefined();
});

test("clampWords ends overflowing prose on a whole word with an ellipsis and leaves unbroken strings to CSS", () => {
  const code =
    "Give a coding task its own thread and review changes beside the conversation. Code keeps your repositories cloned and current for agents to read in place.";
  // Fits whole: unchanged, no ellipsis.
  expect(clampWords(code, () => true)).toBe(code);
  // Cuts inside "your" (character limit 91 holds "Code keeps yo…", not "Code keeps your…"): drops to "keeps…".
  const at91 = (candidate: string) => candidate.length <= 91;
  expect(clampWords(code, at91)).toBe(
    "Give a coding task its own thread and review changes beside the conversation. Code keeps…",
  );
  // Trailing comma before the cut is dropped before the ellipsis.
  const jira =
    "Your Jira issues as an inbox: what needs you first, what you work on next, and each issue to read, comment on and move.";
  expect(clampWords(jira, (candidate) => candidate.length <= 100)).toBe(
    "Your Jira issues as an inbox: what needs you first, what you work on next, and each issue to read…",
  );
  // A single long unbroken address stays intact so CSS overflow-wrap: anywhere breaks it at two lines.
  const urlOnly =
    "https://example.com/quarks/veryLongUnbrokenRepositoryAddressWithNoSpacesAnywhere";
  expect(clampWords(urlOnly, (candidate) => candidate.length <= 40)).toBe(urlOnly);
  // Short words followed by an unbroken address wider than one line also stay intact so line two is not left empty.
  const withUrl = `Install from ${urlOnly}`;
  expect(
    clampWords(
      withUrl,
      (candidate) => candidate.length <= 60,
      (candidate) => candidate.length <= 30,
    ),
  ).toBe(withUrl);
});

test("a tile exposes its full description once to assistive tech and re-clamps when a font loads later", async () => {
  const fullSummary =
    "Give a coding task its own thread and review changes beside the conversation. Code keeps your repositories cloned and current for agents to read in place.";
  const codeEntry = {
    ...entry,
    folder: "code",
    quark: { ...entry.quark, id: "code", title: "Code", summary: fullSummary },
  };
  const f = fixture([
    { ...marketplace, read: { state: "read", commit: "c".repeat(40), quarks: [codeEntry] } },
  ]);
  const fontTarget = new EventTarget();
  const originalFonts = Object.getOwnPropertyDescriptor(document, "fonts");
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: Object.assign(fontTarget, { ready: Promise.resolve() }),
  });
  let maxChars = 200;
  const origClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get() {
      return this.classList?.contains("marketplace-tile-summary") ? 278 : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get() {
      return this.classList?.contains("marketplace-tile-summary") ? 35 : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get() {
      if (!this.classList?.contains("marketplace-tile-summary")) return 0;
      return (this.textContent?.length ?? 0) <= maxChars ? 35 : 70;
    },
  });
  try {
    await render(f.bridge);
    const about = button("About Code");
    expect(about).toBeDefined();
    const describedBy = about?.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const fullEl = describedBy ? document.getElementById(describedBy) : null;
    expect(fullEl?.textContent).toBe(fullSummary);
    const preview = container.querySelector<HTMLElement>(".marketplace-tile-summary");
    expect(preview?.getAttribute("aria-hidden")).toBe("true");
    expect(preview?.textContent).toBe(fullSummary);

    // A wider font finishes loading after the initial document.fonts.ready cycle.
    maxChars = 91;
    await act(async () => {
      fontTarget.dispatchEvent(new Event("loadingdone"));
    });
    expect(preview?.textContent).toBe(
      "Give a coding task its own thread and review changes beside the conversation. Code keeps…",
    );
    // Assistive tech still reads the full untruncated description once.
    expect(fullEl?.textContent).toBe(fullSummary);
    expect(fullEl?.hidden).toBe(true);
  } finally {
    if (originalFonts) Object.defineProperty(document, "fonts", originalFonts);
    else delete (document as { fonts?: unknown }).fonts;
    if (origClientWidth)
      Object.defineProperty(HTMLElement.prototype, "clientWidth", origClientWidth);
    if (origClientHeight)
      Object.defineProperty(HTMLElement.prototype, "clientHeight", origClientHeight);
    if (origScrollHeight)
      Object.defineProperty(HTMLElement.prototype, "scrollHeight", origScrollHeight);
  }
});
