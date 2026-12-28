// @vitest-environment jsdom
import { act, useState } from "react";
import { expect, test } from "vitest";
import { MarketplaceWindow } from "../src/renderer/MarketplaceWindow.tsx";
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
import { container, root, rootPerTest } from "./page-root.ts";

rootPerTest();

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
  const initial = Promise.withResolvers<MarketplacesSnapshot>();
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

test("what Matter's marketplace refuses for all says so with nothing for the agent to fix", async () => {
  const problem = { code: "MARKETPLACE_UNTRUSTED", message: "Fixture: untrusted" };
  const f = fixture([{ ...marketplace, read: { state: "failed", problem } }]);
  await render(f.bridge);
  expect(alert()).toContain("Fixture: untrusted");
  expect(button("Ask Matter to fix it")).toBeUndefined();
});

test("Install… shows its wait, opens the review, whose agent review keeps it open, and only accepting installs", async () => {
  const f = fixture();
  const preparing =
    Promise.withResolvers<Awaited<ReturnType<DesktopBridge["marketplaces"]["prepare"]>>>();
  f.bridge.marketplaces.prepare = (asked) =>
    JSON.stringify(asked) === JSON.stringify(source)
      ? preparing.promise
      : Promise.resolve({ ok: false, problem: { message: "Wrong source" } });
  const accepting = Promise.withResolvers<Awaited<ReturnType<DesktopBridge["quarks"]["accept"]>>>();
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
  const first = Promise.withResolvers<Awaited<ReturnType<DesktopBridge["marketplaces"]["page"]>>>();
  f.bridge.marketplaces.page = async (_, folder) =>
    folder === "pdf"
      ? first.promise
      : {
          ok: true,
          page: {
            screenshots: ["data:image/png;base64,AA=="],
            readme:
              "# Notes guide\n\nPress <kbd>Enter</kbd>.\n\n[Help](https://example.org/help)\n\n![Remote](https://example.org/pixel.png)",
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
  // Drawn as a README is: its inline HTML isn't shown as text.
  expect(container.textContent).toContain("Press Enter.");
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
  const reloading = Promise.withResolvers<void>();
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
  const probing = Promise.withResolvers<QuarksSnapshot>();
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
  const removal =
    Promise.withResolvers<Awaited<ReturnType<DesktopBridge["marketplaces"]["remove"]>>>();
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
