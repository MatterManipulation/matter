// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { QuarksPanel as Panel } from "../src/renderer/QuarksPanel.tsx";
import { QuarkUpdateNotice } from "../src/renderer/QuarkUpdate.tsx";
import { ReviewCard } from "../src/renderer/ReviewCard.tsx";
import { QuarkFacts, ReturnToMarketplace } from "../src/renderer/settings/QuarkOverview.tsx";
import { RemoveQuark } from "../src/renderer/settings/RemoveQuark.tsx";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import type {
  DesktopBridge,
  GitSourceView,
  InstalledQuarkSummary,
  QuarkReview,
  QuarksSnapshot,
} from "../src/sdk/desktop.ts";
import { OFFICIAL_MARKETPLACE, officialRepositoryUrl } from "../src/sdk/marketplace.ts";
import { desktopBridge, installChannel } from "./bridge-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  shown.length = 0;
  opened.length = 0;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const commit = "3f2a1c9e0b5d7a8c6f4e2d1b0a9c8e7f6d5c4b3a";
const url = "git@bitbucket.org:team/quarks.git";
const greeter: InstalledQuarkSummary = {
  id: "greeter",
  installation: "installation-greeter",
  title: "Greeter",
  version: "1.0.0",
  summary: "Greets whoever asks.",
  enabled: true,
  revision: "a".repeat(64),
  source: { kind: "git", url, ref: "main", path: "greeter", commit, tree: "c".repeat(40) },
  dataFolder: "/Users/me/.matter/quarks/greeter",
};
/** Greeter as installed before the update: an older commit, with the newer one offered. */
const outdated: InstalledQuarkSummary = {
  ...greeter,
  source: {
    kind: "git",
    url,
    ref: "main",
    path: "greeter",
    commit: "0".repeat(40),
    tree: "b".repeat(40),
  },
  update: { commit },
};
const review: QuarkReview = {
  id: "review-1",
  kind: "update",
  folder: "/tmp/matter-source-greeter/quark",
  quark: { id: "greeter", title: "Greeter", version: "1.0.0", summary: "Greets whoever asks." },
  source: {
    kind: "git",
    url,
    ref: "main",
    path: "greeter",
    commit,
    tree: "c".repeat(40),
    link: `https://bitbucket.org/team/quarks/commits/${commit}`,
  },
  permissions: [{ id: "greet", title: "Greet as you" }],
};
const empty: QuarksSnapshot = { installed: [], building: [], failed: [] };
const before: QuarksSnapshot = { installed: [outdated], building: [], failed: [] };

/** A Matter showing `shown` (Greeter, outdated, unless a test says otherwise) whose Git source reviews as `offered`. */
function bridge(offered: QuarkReview, shown = before) {
  let snapshot = shown;
  const refused = async () => ({ ok: false as const, problem: { message: "Not here" } });
  const quarks: DesktopBridge["quarks"] = {
    snapshot: async () => snapshot,
    subscribe: () => () => {},
    cancelInstall: async () => {},
    refresh: async () => snapshot,
    installFolder: async () => null,
    setEnabled: refused,
    restart: refused,
    startAgain: refused,
    prepareUpdate: async () => ({ ok: true, review: offered }),
    accept: async () => {
      snapshot = { ...snapshot, installed: [greeter] };
      return { ok: true, quarks: snapshot };
    },
    acceptUpdates: refused,
    discard: async () => {},
    remove: refused,
  };
  return quarks;
}

const buttons = () => [...document.body.querySelectorAll("button")];
const byText = (text: string) => buttons().find((item) => item.textContent === text) ?? null;
async function click(element: Element | null) {
  if (!(element instanceof HTMLButtonElement)) throw new Error("button not found");
  await act(async () => element.click());
}
const named = (label: string) =>
  buttons().find((item) => item.getAttribute("aria-label") === label) ?? null;
/** The open dialog, and what it is called. */
const dialog = () => document.body.querySelector('[role="dialog"]');
const dialogTitle = () => {
  const titled = dialog()?.getAttribute("aria-labelledby");
  return titled ? document.getElementById(titled)?.textContent : null;
};
/** The dialog's button that says `text`; the row behind it may say the same. */
const inDialog = (text: string) =>
  [...(dialog()?.querySelectorAll("button") ?? [])].find((item) => item.textContent === text) ??
  null;

/** The folders the page asked the system's file manager to show. */
const shown: string[] = [];
/** The links the panel opened in the browser. */
const opened: string[] = [];
function renderPanel(quarks: DesktopBridge["quarks"]) {
  return act(async () =>
    root.render(
      <QuarksPanel
        reviewUpdates={() => {}}
        quarks={quarks}
        openable={[]}
        down={{}}
        onOpen={() => {}}
        onAsk={() => {}}
        openExternal={(link) => opened.push(link)}
      />,
    ),
  );
}

function renderUpdate(quarks: DesktopBridge["quarks"], snapshot: QuarksSnapshot = before) {
  return act(async () =>
    root.render(
      <QuarkUpdateNotice
        quarkId="greeter"
        snapshot={snapshot}
        quarks={quarks}
        openExternal={() => {}}
        onAsk={() => {}}
      />,
    ),
  );
}

test("the update card shows the source and what the quark may do, then updates it", async () => {
  await renderPanel(bridge(review));
  await click(named("Update Greeter"));
  expect(dialogTitle()).toContain("Greeter");
  // Where it comes from, its version and its permissions, and the exact code it installs.
  for (const value of [url, "greeter", "1.0.0", "Greet as you"])
    expect(dialog()?.textContent).toContain(value);
  expect(dialog()?.textContent).not.toContain("3f2a1c9");
  await click(inDialog("See the code"));
  expect(opened.at(-1)).toBe(`https://bitbucket.org/team/quarks/commits/${commit}`);
  // Already installed, it is trusted already: nothing says so again.
  expect(dialog()?.textContent).not.toContain("an app on your computer");
  expect(dialog()?.textContent).not.toContain("runs as you");

  await click(inDialog("Update"));
  expect(dialog()).toBeNull();
  // Its version changes nothing the person does here; an update's review says it.
  expect(container.textContent).not.toContain("1.0.0");
});

test("an ID installed from another source cannot be accepted, and the card says what to do", async () => {
  await act(async () =>
    root.render(
      <ReviewCard
        held={{
          state: "shown",
          review: {
            ...review,
            kind: "install",
            taken: {
              code: "QUARK_ID_TAKEN",
              message: "Greeter is already installed from /Users/me/greeter",
              guidance: "Give this quark another ID, or remove the installed one first.",
            },
          },
        }}
        busy={false}
        openExternal={() => {}}
        onAsk={() => {}}
        onAccept={() => {}}
        onCancel={() => {}}
      />,
    ),
  );
  expect(byText("Install")?.disabled).toBe(true);
  // What a first install means, said before the person accepts.
  expect(document.body.textContent).toContain("It can do anything an app on your computer can.");
  expect(document.body.querySelector('[role="alert"]')?.textContent).toBe(
    "Greeter is already installed from /Users/me/greeter. Give this quark another ID, or remove the installed one first.",
  );
});

test("a quark's switch shows where it is going at once, keeps the focus, and takes no second press", async () => {
  const quarks = bridge(review);
  const switched: [string, boolean][] = [];
  let changed = () => {};
  quarks.setEnabled = (id, enabled) => {
    switched.push([id, enabled]);
    return new Promise((resolve) => {
      changed = () => resolve({ ok: true, quarks: before });
    });
  };
  await renderPanel(quarks);
  const turn = named("Greeter");
  expect(turn?.getAttribute("role")).toBe("switch");
  expect(turn?.getAttribute("aria-checked")).toBe("true");
  turn?.focus();
  await click(turn);
  expect(turn?.getAttribute("aria-checked")).toBe("false");
  expect(turn?.getAttribute("aria-disabled")).toBe("true");
  // Past the next frame, where the page takes the focus from what can't hold it.
  await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  expect(document.activeElement).toBe(turn);
  await click(turn);
  expect(switched).toEqual([["greeter", false]]);
  await act(async () => changed());
  expect(document.activeElement).toBe(turn);
  expect(turn?.hasAttribute("aria-disabled")).toBe(false);
});

test("a switch stays where it was flipped to when main's push of the change comes before its answer", async () => {
  const main = installChannel(async () => before);
  let answered = () => {};
  const quarks: DesktopBridge["quarks"] = {
    ...main.quarks,
    setEnabled: () =>
      new Promise((resolve) => {
        answered = () => resolve({ ok: true, quarks: before });
      }),
  };
  await renderPanel(quarks);
  const turn = named("Greeter");
  await click(turn);
  expect(turn?.getAttribute("aria-checked")).toBe("false");
  const off = before.installed.map((quark) => ({ ...quark, enabled: false }));
  await act(async () => main.push({ ...before, installed: off }));
  expect(named("Greeter")?.getAttribute("aria-checked")).toBe("false");
  await act(async () => answered());
  expect(named("Greeter")?.getAttribute("aria-checked")).toBe("false");
});

test("a switch Matter refuses goes back, and its row says why", async () => {
  const quarks = bridge(review);
  quarks.setEnabled = async () => ({
    ok: false,
    problem: { message: "Greeter's package can't be read." },
  });
  await renderPanel(quarks);
  await click(named("Greeter"));
  expect(named("Greeter")?.getAttribute("aria-checked")).toBe("true");
  expect(named("Greeter")?.closest("li")?.textContent).toContain(
    "Greeter's package can't be read.",
  );
});

test("Remove on a quark's page says all that goes, shows where the data is, and deletes it only when asked", async () => {
  const quarks = bridge(review, { ...before, installed: [greeter] });
  const removed: { data: "keep" | "delete" }[] = [];
  quarks.remove = async (target, options) => {
    if (target.installation === greeter.installation) removed.push(options);
    return { ok: true, quarks: empty };
  };
  let gone = 0;
  await renderRemove(quarks, "greeter", () => gone++);
  await click(byText("Remove…"));
  for (const goes of ["passwords", "allowed actions", "agents", "notification setting"])
    expect(dialog()?.textContent).toContain(goes);
  await click(inDialog("Show in Finder"));
  expect(shown).toEqual([greeter.dataFolder]);
  await click(inDialog("Remove"));
  await click(byText("Remove…"));
  const deleting = [...(dialog()?.querySelectorAll("label") ?? [])]
    .find((label) => label.textContent === "Also delete its data")
    ?.querySelector("input");
  expect(deleting?.checked).toBe(false);
  await act(async () => deleting?.click());
  await click(inDialog("Remove"));
  expect(removed).toEqual([{ data: "keep" }, { data: "delete" }]);
  expect(gone).toBe(2);
});

test("Remove takes the installation its dialog showed, though the quark changed while it was open", async () => {
  const main = installChannel(async () => ({ ...before, installed: [greeter] }));
  const asked: unknown[] = [];
  const quarks: DesktopBridge["quarks"] = {
    ...main.quarks,
    remove: async (target) => {
      asked.push(target);
      return { ok: true, quarks: empty };
    },
  };
  await renderRemove(quarks, "greeter");
  await click(byText("Remove…"));
  await act(async () =>
    main.push({
      ...before,
      installed: [
        { ...greeter, installation: "another installation", revision: "a newer revision" },
      ],
    }),
  );
  await click(inDialog("Remove"));
  expect(asked).toEqual([
    { id: greeter.id, installation: greeter.installation, revision: greeter.revision },
  ]);
});

test("a quark Matter ships has no Remove, and a refused removal says why where it was asked", async () => {
  const shipped = { ...greeter, id: "appearance", source: { kind: "matter" as const } };
  const quarks = bridge(review, { ...before, installed: [greeter, shipped] });
  await renderRemove(quarks, "appearance");
  expect(byText("Remove…")).toBeNull();
  expect(container.textContent).toBe("");
  await renderRemove(quarks, "greeter");
  await click(byText("Remove…"));
  await click(inDialog("Remove"));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Not here");
});

function renderRemove(quarks: DesktopBridge["quarks"], quarkId: string, onRemoved = () => {}) {
  const computer = desktopBridge({
    quarks,
    showInFolder: async (path) => {
      shown.push(path);
    },
  });
  return act(async () =>
    root.render(
      <ShellAtoms bridge={computer}>
        <RemoveQuark
          quarkId={quarkId}
          bridge={{ quarks, machine: "darwin" }}
          onRemoved={onRemoved}
          onAskToFix={() => {}}
        />
      </ShellAtoms>,
    ),
  );
}

function QuarksPanel(props: React.ComponentProps<typeof Panel>) {
  return (
    <ShellAtoms bridge={desktopBridge({ quarks: props.quarks })}>
      <Panel {...props} />
    </ShellAtoms>
  );
}

/** Matter's page, which outlives its windows: Settings → Quarks or nothing open. */
function renderPage(quarks: DesktopBridge["quarks"], showing: { panels?: number }) {
  const page = desktopBridge({ quarks });
  return act(async () =>
    root.render(
      <ShellAtoms bridge={page}>
        {["Settings", "another Settings"].slice(0, showing.panels ?? 0).map((window) => (
          <Panel
            reviewUpdates={() => {}}
            key={window}
            quarks={quarks}
            openable={[]}
            down={{}}
            onOpen={() => {}}
            onAsk={() => {}}
            openExternal={() => {}}
          />
        ))}
      </ShellAtoms>,
    ),
  );
}

/** Greeter removed elsewhere and another quark installed under its ID: a new installation. */
const replacement: InstalledQuarkSummary = {
  ...greeter,
  installation: "installation-greeter-2",
  title: "New Greeter",
  revision: "b".repeat(64),
};

/** `quarks` whose snapshot the test pushes. */
function pushing(quarks: DesktopBridge["quarks"]) {
  let push = (_: QuarksSnapshot) => {};
  quarks.subscribe = (listener) => {
    push = listener;
    return () => {};
  };
  return (snapshot: QuarksSnapshot) => act(async () => push(snapshot));
}

test("a switch's failure kept while Settings was closed doesn't show on a replacement installation with the same ID", async () => {
  const quarks = bridge(review, { ...before, installed: [greeter] });
  quarks.setEnabled = async () => ({
    ok: false,
    problem: { message: "The old package is unreadable." },
  });
  const push = pushing(quarks);
  await renderPage(quarks, { panels: 1 });
  await click(named("Greeter"));
  expect(container.textContent).toContain("The old package is unreadable.");
  await renderPage(quarks, {});
  await push({ ...before, installed: [replacement] });
  await renderPage(quarks, { panels: 1 });
  expect(named("New Greeter")).not.toBeNull();
  expect(container.textContent).not.toContain("The old package is unreadable.");
});

test("a review whose window closes on its card is discarded, as Cancel does", async () => {
  const discarded: string[] = [];
  const quarks = {
    ...bridge(review),
    discard: async (id: string) => {
      discarded.push(id);
    },
  };
  await renderUpdate(quarks);
  await click(byText("Update…"));
  expect(dialog()).not.toBeNull();
  await act(async () => root.render(null));
  expect(discarded).toEqual([review.id]);
});

test("a review that arrives after its window closed is discarded, never left behind", async () => {
  const discarded: string[] = [];
  let arrive = () => {};
  const quarks = {
    ...bridge(review),
    // The fetch is slow: the window closes before it ends.
    prepareUpdate: () =>
      new Promise<{ ok: true; review: QuarkReview }>((resolve) => {
        arrive = () => resolve({ ok: true, review });
      }),
    discard: async (id: string) => {
      discarded.push(id);
    },
  };
  await renderUpdate(quarks);
  await click(byText("Update…"));
  await act(async () => root.render(null));
  expect(discarded).toEqual([]);
  await act(async () => arrive());
  expect(discarded).toEqual([review.id]);
});

test("Cancel waits on the card for its review's discard; one that fails says why there, and Retry closes it", async () => {
  let answer = { resolve: () => {}, reject: (_: Error) => {} };
  const quarks = {
    ...bridge(review),
    discard: () =>
      new Promise<void>((resolve, reject) => {
        answer = { resolve, reject };
      }),
  };
  await renderUpdate(quarks);
  await click(byText("Update…"));
  await click(byText("Cancel"));
  // The card stays while its copy goes, and nothing installs from it meanwhile.
  expect(byText("Closing…")?.disabled).toBe(true);
  expect(byText("Update")?.disabled).toBe(true);
  await act(async () => answer.reject(new Error("The review's folder is in use")));
  expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(
    "The review's folder is in use",
  );
  expect(byText("Update")?.disabled).toBe(true);
  await click(byText("Try again"));
  expect(byText("Closing…")?.disabled).toBe(true);
  await act(async () => answer.resolve());
  expect(dialog()).toBeNull();
});

test("an accepted review is its install's: closing its window while it builds discards nothing", async () => {
  const discarded: string[] = [];
  const quarks = {
    ...bridge(review),
    accept: () => new Promise<never>(() => {}),
    discard: async (id: string) => {
      discarded.push(id);
    },
  };
  await renderUpdate(quarks);
  await click(byText("Update…"));
  await click(byText("Update"));
  expect(dialog()).toBeNull();
  await act(async () => root.render(null));
  expect(discarded).toEqual([]);
});

test("an official quark on a test branch shows as a test branch and switches back to Matter's marketplace only on the computer", async () => {
  const officialUrl = officialRepositoryUrl("quark-code");
  const officialDescriptor = (source: QuarkDescriptor["source"]): QuarkDescriptor => ({
    installation: "installation-code",
    revision: "a".repeat(64),
    enabled: true,
    status: "ready",
    run: 1,
    source,
    manifest: {
      id: "code",
      title: "Code",
      version: "1.2.0",
      kit: "2026.11.01.20",
      description: "Works on code.",
      icon: "icon.svg",
      operations: [],
    },
  });
  const officialMarketplaceQuark = officialDescriptor({
    kind: "git",
    url: officialUrl,
    list: { url: OFFICIAL_MARKETPLACE.url },
    commit,
    tree: "c".repeat(40),
  });
  const testBranchQuark = officialDescriptor({
    kind: "git",
    url: officialUrl,
    ref: "my-branch",
    commit,
    tree: "c".repeat(40),
  });

  // Official marketplace install shows "Matter's marketplace" and no switch-back button.
  await act(async () =>
    root.render(
      <ShellAtoms key="official" bridge={desktopBridge()}>
        <QuarkFacts quark={officialMarketplaceQuark} />
        <ReturnToMarketplace
          quark={officialMarketplaceQuark}
          onAsk={() => {}}
          onAskToFix={() => {}}
        />
      </ShellAtoms>,
    ),
  );
  expect(container.textContent).toContain("Matter's marketplace");
  expect(byText("Back to Matter's marketplace")).toBeNull();

  // Official repo on a Git ref shows "Test branch · my-branch", never "Matter's marketplace" in From,
  // and offers Back to Matter's marketplace on the computer.
  const prepared: GitSourceView[] = [];
  const accepted: string[] = [];
  const officialReview: QuarkReview = {
    id: "review-back",
    kind: "update",
    folder: "/tmp/matter-review-code/quark",
    quark: { id: "code", title: "Code", version: "1.0.0", summary: "Works on code." },
    source: {
      kind: "git",
      url: officialUrl,
      list: { url: OFFICIAL_MARKETPLACE.url },
      commit: "d".repeat(40),
      tree: "e".repeat(40),
    },
    permissions: [],
  };
  const computer = desktopBridge({
    marketplaces: {
      snapshot: async () => ({ marketplaces: [] }),
      subscribe: () => () => {},
      read: async () => {},
      add: async () => ({ ok: false, problem: { message: "No" } }),
      remove: async () => ({ ok: false, problem: { message: "No" } }),
      page: async () => ({ ok: false, problem: { message: "No" } }),
      prepare: async (source) => {
        prepared.push(source);
        return { ok: true, review: officialReview };
      },
    },
    quarks: {
      ...bridge(officialReview, empty),
      accept: async (id) => {
        accepted.push(id);
        return { ok: true, quarks: empty };
      },
    },
  });
  await act(async () =>
    root.render(
      <ShellAtoms key="branch" bridge={computer}>
        <QuarkFacts quark={testBranchQuark} />
        <ReturnToMarketplace quark={testBranchQuark} onAsk={() => {}} onAskToFix={() => {}} />
      </ShellAtoms>,
    ),
  );
  expect(container.textContent).toContain("Test branch · my-branch");
  await click(byText("Back to Matter's marketplace"));
  expect(prepared).toEqual([{ url: officialUrl, list: { url: OFFICIAL_MARKETPLACE.url } }]);
  expect(dialogTitle()).toBe("Update Code?");
  await click(inDialog("Update"));
  expect(accepted).toEqual(["review-back"]);

  // Away (not inApp): still shows Test branch (never Matter's marketplace) and no switch-back button.
  await act(async () =>
    root.render(
      <ShellAtoms key="away" bridge={desktopBridge({ inApp: false })}>
        <QuarkFacts quark={testBranchQuark} />
        <ReturnToMarketplace quark={testBranchQuark} onAsk={() => {}} onAskToFix={() => {}} />
      </ShellAtoms>,
    ),
  );
  expect(container.textContent).toContain("Test branch · my-branch");
  expect(container.textContent).not.toContain("Matter's marketplace");
  expect(byText("Back to Matter's marketplace")).toBeNull();
});
