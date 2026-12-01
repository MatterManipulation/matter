// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { QuarkNeedsUpdateError } from "../src/installer/failures.ts";
import { MarketplaceWindow } from "../src/renderer/MarketplaceWindow.tsx";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import type { DesktopBridge, QuarksSnapshot } from "../src/sdk/desktop.ts";
import { problemOf } from "../src/sdk/errors.ts";
import type { MarketplacesSnapshot, MarketplaceView } from "../src/sdk/marketplace.ts";
import { platformsLabel, QUARK_PLATFORMS, quarkPlatformOf } from "../src/sdk/quark-platforms.ts";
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
async function type(name: string, value: string) {
  const label = [...document.body.querySelectorAll("label")].find(
    (each) => each.textContent === name,
  );
  const input = label?.htmlFor
    ? document.getElementById(label.htmlFor)
    : [...document.body.querySelectorAll("input")].find(
        (each) => each.getAttribute("aria-label") === name,
      );
  if (!(input instanceof HTMLInputElement)) throw new Error(`No field ${name}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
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

const needsUpdate = problemOf(
  QuarkNeedsUpdateError.of({}, "Fixture build output", {
    kind: "offered",
    commit: "c".repeat(40),
  }),
);
const failedInstall = (problem = needsUpdate): QuarksSnapshot["failed"][number] => ({
  id: "failed-pdf",
  quark: "pdf",
  title: "PDF",
  kind: "install",
  by: "person",
  source: review.source,
  reason: problem.message,
  problem,
});
const pdfTile = () => container.querySelector('[aria-label="PDF"]');

test("Marketplace's icon-only clear button shows its name on keyboard focus", async () => {
  await render(fixture().bridge);
  await type("Search quarks", "pdf");
  const clear = button("Clear Search quarks");
  if (!clear) throw new Error("Missing clear button");
  await act(async () => clear.focus());
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Clear");
  await click("Clear Search quarks");
  expect(document.querySelector<HTMLInputElement>('input[aria-label="Search quarks"]')?.value).toBe(
    "",
  );
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Search quarks");
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
});

test("a marketplace install that needs its maker's update fails on its tile and page, without a window notice or agent button", async () => {
  const f = fixture();
  const failure = failedInstall();
  f.bridge.marketplaces.prepare = async () => ({ ok: true, review });
  f.bridge.quarks.accept = async () => {
    f.quarks({ installed: [], building: [], failed: [failure] });
    return { ok: false, problem: failure.problem, failureId: failure.id };
  };
  await render(f.bridge);
  await click("Install PDF");
  await click("Install");
  expect(pdfTile()?.querySelector('[role="alert"]')?.textContent).toBe(
    "Needs an update for this Matter",
  );
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(pdfTile()?.textContent).not.toContain(entry.quark.summary);
  expect(button("Ask Matter to fix it")).toBeUndefined();
  expect(button("Install PDF")).toBeUndefined();
  await click("About PDF");
  expect(pdfTile()?.querySelector('[role="alert"]')?.textContent).toBe(failure.problem.message);
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(button("Install PDF")).toBeUndefined();
  // Clearing the single owner's snapshot clears the page too: no reply copy survives.
  await act(async () => f.quarks({ installed: [], building: [], failed: [] }));
  expect(alert()).toBe("");
  expect(button("Install PDF")).toBeDefined();
});

test("Reload of the same commit keeps the failure; another listed commit clears the tile and restores Install", async () => {
  const f = fixture();
  f.quarks({ installed: [], building: [], failed: [failedInstall()] });
  f.bridge.marketplaces.read = async () => {};
  await render(f.bridge);
  expect(button("Install PDF")).toBeUndefined();
  await click("Reload Team");
  expect(pdfTile()?.querySelector('[role="alert"]')?.textContent).toBe(needsUpdate.message);
  await act(async () =>
    f.markets({
      marketplaces: [
        {
          ...marketplace,
          read: {
            state: "read",
            commit: "d".repeat(40),
            quarks: [{ ...entry, tree: "e".repeat(40) }],
          },
        },
      ],
    }),
  );
  expect(alert()).toBe("");
  expect(pdfTile()?.textContent).toContain(entry.quark.summary);
  expect(button("Install PDF")?.disabled).toBe(false);
});

test("a failure of another source with the same quark ID doesn't mark this tile", async () => {
  const f = fixture();
  f.quarks({
    installed: [],
    building: [],
    failed: [{ ...failedInstall(), source: { kind: "folder", path: "/work/pdf" } }],
  });
  await render(f.bridge);
  expect(alert()).toBe("");
  expect(button("Install PDF")?.disabled).toBe(false);
});

test.each(["QUARK_BUILD_FAILED", "PROVIDER_MISSING", "QUARK_DISK_FULL"])(
  "%s keeps its own words on its tile with recovery, once",
  async (code) => {
    const f = fixture();
    const failure = failedInstall({ code, message: `Fixture ${code}` });
    f.bridge.marketplaces.prepare = async () => ({ ok: true, review });
    f.bridge.quarks.accept = async () => {
      f.quarks({ installed: [], building: [], failed: [failure] });
      return { ok: false, problem: failure.problem, failureId: failure.id };
    };
    await render(f.bridge);
    await click("Install PDF");
    await click("Install");
    expect(pdfTile()?.querySelector('[role="alert"]')?.textContent).toBe(failure.problem.message);
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    await click("Ask Matter to fix it");
    expect(output("Conversation draft")).toContain(`PDF: ${failure.problem.message}`);
  },
);

test("a review refused before the installer has a record says why on the tile it came from", async () => {
  const f = fixture();
  f.bridge.marketplaces.prepare = async () => ({
    ok: false,
    problem: { message: "Fixture fetch refused" },
  });
  await render(f.bridge);
  await click("Install PDF");
  expect(pdfTile()?.querySelector('[role="alert"]')?.textContent).toBe("Fixture fetch refused");
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
});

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

test("search and the sidebar filter together, and Git failures offer a draft for the exact repository", async () => {
  const other: MarketplaceView = {
    ...marketplace,
    url: "https://example.org/quarks.git",
    name: "Friends",
    read: {
      state: "read",
      quarks: [
        {
          ...entry,
          folder: "notes",
          quark: { ...entry.quark, id: "notes", title: "Notes", summary: "Write documents." },
        },
      ],
    },
  };
  const f = fixture([marketplace, other]);
  await render(f.bridge);
  await type("Search quarks", "DOCUMENTS pdf");
  expect(button("About PDF")).toBeDefined();
  expect(button("About Notes")).toBeUndefined();
  await click("Friends");
  expect(button("About PDF")).toBeUndefined();
  await type("Search quarks", "");
  expect(button("About Notes")).toBeDefined();
  await act(async () =>
    f.markets({
      marketplaces: [
        marketplace,
        {
          ...other,
          read: {
            state: "failed",
            problem: { code: "GIT_AUTH", message: "Fixture access refused" },
          },
        },
      ],
    }),
  );
  expect(alert()).toContain("Fixture access refused");
  await click("Ask Matter to set up access");
  expect(output("Conversation draft")).toContain(other.url);
  expect(button("About Notes")).toBeUndefined();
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

test("Matter's site out of reach says so, with the head's Reload to try again and nothing for the agent", async () => {
  const f = fixture([
    {
      ...marketplace,
      read: {
        state: "failed",
        problem: {
          code: "SITE_UNREACHABLE",
          message: "Fixture: the site is out of reach",
          guidance: "Check your connection.",
        },
      },
    },
  ]);
  await render(f.bridge);
  expect(alert()).toContain("Fixture: the site is out of reach. Check your connection.");
  expect(button("Ask Matter to fix it")).toBeUndefined();
  expect(button("Reload Team")).toBeDefined();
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

test("a list's quark reviews and reads its page from its own repository, and a bad entry says its own problem", async () => {
  const own = "git@bitbucket.org:team/quark-pdf.git";
  const { folder: _, ...rest } = entry;
  const f = fixture([
    {
      ...marketplace,
      read: {
        state: "read",
        commit: "c".repeat(40),
        quarks: [
          { ...rest, url: own, commit: "d".repeat(40) },
          {
            url: "git@bitbucket.org:team/quarks.git",
            code: "MARKETPLACE_ENTRY_NOT_A_QUARK",
            problem: "Fixture: not one quark",
          },
        ],
      },
    },
  ]);
  const asked: unknown[] = [];
  f.bridge.marketplaces.prepare = async (source) => {
    asked.push(source);
    return { ok: false, problem: { message: "Fixture: no review" } };
  };
  f.bridge.marketplaces.page = async (pageUrl, path) => {
    asked.push([pageUrl, path]);
    return { ok: true, page: { screenshots: [], readme: "From its own repository" } };
  };
  await render(f.bridge);
  expect(container.textContent).toContain("Fixture: not one quark");
  await click("Install PDF");
  await click("About PDF");
  expect(container.textContent).toContain("From its own repository");
  // Its own repository's root, on that repository's default branch.
  expect(asked).toEqual([{ url: own }, [own, undefined]]);
  // An install that failed at the commit its repository was read at shows on its tile.
  await click("Back to quarks");
  await act(async () =>
    f.quarks({
      installed: [],
      building: [],
      failed: [
        {
          ...failedInstall({ code: "BUILD_FAILED", message: "Fixture: its build failed" }),
          source: { kind: "git", url: own, ref: "main", commit: "d".repeat(40), tree: entry.tree },
        },
      ],
    }),
  );
  expect(pdfTile()?.textContent).toContain("Fixture: its build failed");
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

test("a quark's pictures open at full size before its prose and named allowed actions", async () => {
  const f = fixture();
  const pictures = ["data:image/png;base64,AA==", "data:image/png;base64,BB=="];
  f.bridge.marketplaces.page = async () => ({
    ok: true,
    page: {
      screenshots: pictures,
      readme:
        "Review a document together.\n\n## Using PDF\n\nOpen a document.\n\n## Allowed actions\n\n- Read your documents\n- Publish a revised document",
    },
  });
  await render(f.bridge);
  await click("About PDF");
  const gallery = container.querySelector('section[aria-label="PDF pictures"]');
  const prose = container.querySelector('article[aria-label="About PDF"]');
  const allowed = [...container.querySelectorAll("h2")].find(
    (heading) => heading.textContent === "Allowed actions",
  );
  const install = button("Install PDF");
  expect(install?.compareDocumentPosition(gallery as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(gallery?.compareDocumentPosition(prose as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(prose?.textContent?.indexOf("Open a document.")).toBeLessThan(
    prose?.textContent?.indexOf("Allowed actions") ?? -1,
  );
  expect(prose?.textContent).toContain("Review a document together.");
  expect(allowed?.textContent).toBe("Allowed actions");
  expect(prose?.textContent).toContain("Read your documents");
  expect(prose?.textContent).toContain("Publish a revised document");
  for (const [index, source] of pictures.entries()) {
    const opener = button(`Open PDF picture ${index + 1}`);
    opener?.focus();
    await click(`Open PDF picture ${index + 1}`);
    const dialog = document.querySelector('[role="dialog"]');
    const title = document.getElementById(dialog?.getAttribute("aria-labelledby") ?? "");
    expect(title?.textContent).toBe(`PDF, picture ${index + 1}`);
    expect(dialog?.querySelector("img")?.src).toBe(source);
    await click("Actual size");
    expect(button("Fit")).toBeDefined();
    await click("Fit");
    expect(button("Actual size")).toBeDefined();
    await click("Close");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
  }
});

test("a quark with no pictures or README still names its allowed actions", async () => {
  const f = fixture([
    {
      ...marketplace,
      read: { state: "read", quarks: [{ ...entry, readme: false, screenshots: 0 }] },
    },
  ]);
  f.bridge.marketplaces.page = async () => ({
    ok: true,
    page: { screenshots: [], readme: "## Allowed actions\n\n- Read your documents" },
  });
  await render(f.bridge);
  await click("About PDF");
  expect(container.querySelector('section[aria-label="PDF pictures"]')).toBeNull();
  expect(container.querySelector('article[aria-label="About PDF"]')?.textContent).toContain(
    "Read your documents",
  );
});

test("only a completed listing marks installed folders gone, while broken entries stay visible", async () => {
  const f = fixture([{ ...marketplace, read: { state: "reading" } }]);
  f.quarks({ installed: [installed], building: [], failed: [] });
  await render(f.bridge);
  expect(button("Open PDF")).toBeUndefined();
  await act(async () =>
    f.markets({
      marketplaces: [
        {
          ...marketplace,
          read: { state: "read", quarks: [{ folder: "pdf", problem: "Broken PDF fixture" }] },
        },
      ],
    }),
  );
  // Broken, it stays listed; what's wrong is its publisher's to fix, never shown.
  expect(alert()).toBeTruthy();
  expect(alert()).not.toContain("Broken PDF fixture");
  expect(button("Open PDF")).toBeUndefined();
  await act(async () =>
    f.markets({
      marketplaces: [{ ...marketplace, read: { state: "read", quarks: [] } }],
    }),
  );
  await click("Open PDF");
  expect(output("Opened quark")).toBe("pdf");
});

test("adding preserves the chosen branch, shows its wait, and only personal marketplaces can be removed", async () => {
  const official = {
    ...marketplace,
    official: true,
    name: "Matter",
    url: "https://github.com/MatterManipulation/quarks.git",
  };
  const f = fixture([official]);
  const adding = deferred<Awaited<ReturnType<DesktopBridge["marketplaces"]["add"]>>>();
  f.bridge.marketplaces.add = (source) =>
    source.url === url && source.ref === "release"
      ? adding.promise
      : Promise.resolve({ ok: false, problem: { message: "Wrong source" } });
  f.bridge.marketplaces.remove = async (removed) => {
    if (removed !== url) return { ok: false, problem: { message: "Wrong removal" } };
    f.markets({ marketplaces: [official] });
    return { ok: true, marketplaces: { marketplaces: [official] } };
  };
  await render(f.bridge);
  expect(button("Remove Matter")).toBeUndefined();
  await click("Add marketplace");
  await type("URL", url);
  await type("Branch or tag", "release");
  await click("Add");
  expect(button("Adding…")?.disabled).toBe(true);
  // Main pushes the marketplaces as they change, then answers.
  await act(async () => {
    f.markets({ marketplaces: [official, marketplace] });
    adding.resolve({ ok: true, marketplaces: { marketplaces: [official, marketplace] } });
  });
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  await click("Team");
  await click("Remove Team");
  expect(button("Team")).toBeUndefined();
  expect(button("Matter")).toBeDefined();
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

test("an installed quark remains openable when it disappears while its page is open", async () => {
  const f = fixture();
  f.quarks({ installed: [installed], building: [], failed: [] });
  await render(f.bridge);
  await click("About PDF");
  await act(async () =>
    f.markets({
      marketplaces: [{ ...marketplace, read: { state: "read", quarks: [] } }],
    }),
  );
  await click("Open PDF");
  expect(output("Opened quark")).toBe("pdf");
  expect(button("Install PDF")).toBeUndefined();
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

test("a review's wait stays in view when main's push lands before its reply", async () => {
  const f = fixture();
  const replying = deferred<{ ok: true; review: typeof review }>();
  f.bridge.marketplaces.prepare = () => replying.promise;
  await render(f.bridge);
  await click("Install PDF");
  expect(status()).toContain("Preparing");
  await act(async () => f.markets({ marketplaces: [marketplace] }));
  expect(status()).toContain("Preparing");
  await act(async () => replying.resolve({ ok: true, review }));
  expect(status()).not.toContain("Preparing");
  expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
});

test("a quark turned off opens in Settings, saying so on its button", async () => {
  const f = fixture();
  f.quarks({ installed: [{ ...installed, enabled: false }], building: [], failed: [] });
  await render(f.bridge);
  expect(button("Open PDF")?.textContent).toBe("Turn on in Settings");
});

test("a quark that can't run says why in place of Open, beside its update", async () => {
  const f = fixture();
  if (installed.source.kind !== "git") throw new Error("The fixture installs from Git");
  f.quarks({
    installed: [
      {
        ...installed,
        problem: "Needs an update for this Matter",
        source: { ...installed.source, tree: "c".repeat(40) },
      },
    ],
    building: [],
    failed: [],
  });
  await render(f.bridge);
  expect(button("Open PDF")).toBeUndefined();
  expect(document.body.textContent).toContain("Needs an update for this Matter");
  expect(button("Update PDF")).toBeDefined();
});

test("a quark made for other systems says which, and offers nothing to install", async () => {
  const elsewhere = QUARK_PLATFORMS.find((each) => each !== quarkPlatformOf(process.platform));
  if (!elsewhere) throw new Error("No other system");
  const listed = { ...entry, quark: { ...entry.quark, platforms: [elsewhere] } };
  const f = fixture([
    { ...marketplace, read: { state: "read", commit: "c".repeat(40), quarks: [listed] } },
  ]);
  await render(f.bridge);
  expect(button("About PDF")?.textContent).toContain(platformsLabel([elsewhere]));
  expect(button("Install PDF")).toBeUndefined();
});

test("a quark written for a newer kit than this Matter's says it needs a newer Matter, and offers nothing to install", async () => {
  const listed = { ...entry, quark: { ...entry.quark, kit: "2999.01.01.00" } };
  const f = fixture([
    { ...marketplace, read: { state: "read", commit: "c".repeat(40), quarks: [listed] } },
  ]);
  await render(f.bridge);
  expect(document.body.textContent).toContain("Needs a newer Matter");
  expect(button("Install PDF")).toBeUndefined();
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

test("a quark the person changed says so on its tile, and installing the original replaces it after its own card", async () => {
  const f = fixture();
  f.bridge.marketplaces.prepare = async () => ({
    ok: true,
    review: { ...review, returning: { version: "1.0.0" } },
  });
  await render(f.bridge);
  await act(async () =>
    f.quarks({
      installed: [
        {
          ...installed,
          source: {
            kind: "folder",
            path: "/home/me/.matter/workshop/pdf",
            upstream: {
              url,
              ref: "release",
              path: "pdf",
              commit: "a".repeat(40),
              tree: entry.tree,
              version: "1.0.0",
              title: "PDF",
            },
          },
        },
      ],
      building: [],
      failed: [],
    }),
  );
  expect(container.textContent).toContain("You have your version.");
  expect(button("Update PDF")).toBeUndefined();
  await click("Replace PDF with the original");
  expect(document.body.textContent).toContain("Replace PDF?");
  expect(document.body.textContent).toContain(
    "Your version (1.0.0). Its data is kept, and its allowed actions are switched off",
  );
  expect(button("Replace")).toBeDefined();
});

test("an inventory warning keeps the marketplace's install actions available", async () => {
  const f = fixture();
  await render(f.bridge);
  await act(async () =>
    f.quarks({ installed: [], building: [], failed: [], problem: "Inventory warning" }),
  );
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("Inventory warning");
  expect(button("Install PDF")?.disabled).toBe(false);
});
