import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { quarkStartFailed } from "../src/installer/failures.ts";
import { reasonFor } from "../src/installer/status.ts";
import { InstallCard, unwatchedInstalls } from "../src/renderer/InstallCard.tsx";
import { MatterMenu } from "../src/renderer/MatterMenu.tsx";
import { headline, matterStatus } from "../src/renderer/matter-status.tsx";
import { QuarksPanel as Panel, TOOLS_WORDS } from "../src/renderer/QuarksPanel.tsx";
import { UpdatesCard, updatesLine, waitingUpdates } from "../src/renderer/UpdatesCard.tsx";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { InstalledQuarkSummary, QuarkReview, QuarksSnapshot } from "../src/sdk/desktop.ts";
import type { Problem } from "../src/sdk/errors.ts";
import { WindowFrameContext } from "../src/ui/frame.tsx";
import { ModalBackdrop, ModalPanel } from "../src/ui/Modal.tsx";
import { desktopBridge, noQuarkChanges } from "./bridge-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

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

const url = "git@bitbucket.org:team/quarks.git";
const gitSource = (commit: string) =>
  ({ kind: "git", url, ref: "main", path: "x", commit, tree: "c".repeat(40) }) as const;
const quark = (id: string, title: string): InstalledQuarkSummary => ({
  id,
  installation: `installation-${id}`,
  title,
  version: "1.0.0",
  summary: `${title} does things.`,
  enabled: true,
  revision: "a".repeat(64),
  source: gitSource("0".repeat(40)),
  update: { commit: "1".repeat(40) },
});
const review = (
  id: string,
  title: string,
  changes: Partial<NonNullable<QuarkReview["changes"]>> = {},
): QuarkReview => ({
  id: `review-${id}`,
  kind: "update",
  folder: `/tmp/copy-${id}`,
  quark: { id, title, version: "2.0.0", summary: "" },
  source: gitSource("1".repeat(40)),
  permissions: [],
  current: { version: "1.0.0", source: gitSource("0".repeat(40)) },
  changes: {
    version: { from: "1.0.0", to: "2.0.0" },
    permissionsAdded: [],
    permissionsRemoved: [],
    ...changes,
  },
});

const notes = quark("notes", "Notes");
const code = quark("code", "Code");

/** A Matter whose updates answer as `answers` says, recording what's asked. */
function world(answers: Record<string, QuarkReview | Problem>) {
  const asked: string[] = [];
  const discarded: string[] = [];
  const accepted: string[][] = [];
  const held: (() => void)[] = [];
  let holding = false;
  return {
    asked,
    discarded,
    accepted,
    /** Holds each prepare until `release`. */
    hold: () => {
      holding = true;
    },
    release: () => held.shift()?.(),
    quarks: {
      prepareUpdate: async (id: string) => {
        asked.push(id);
        if (holding) await new Promise<void>((done) => held.push(done));
        const answer = answers[id];
        if (!answer) throw new Error(`Nothing for ${id}`);
        return "kind" in answer
          ? { ok: true as const, review: answer }
          : { ok: false as const, problem: answer };
      },
      acceptUpdates: async (ids: string[]) => {
        accepted.push(ids);
        return { ok: true as const, quarks: { installed: [], building: [], failed: [] } };
      },
      discard: async (id: string) => {
        discarded.push(id);
      },
    },
  };
}

let closed = 0;
let draft = "";
let problem: Problem | undefined;
async function show(w: ReturnType<typeof world>, updates = [notes, code], cantBuild?: string) {
  closed = 0;
  draft = "";
  problem = undefined;
  await act(async () =>
    root.render(
      <UpdatesCard
        updates={updates}
        quarks={w.quarks}
        {...(cantBuild ? { cantBuild } : {})}
        openExternal={() => {}}
        onAsk={(text) => {
          draft = text;
        }}
        onClose={() => {
          closed++;
        }}
        onProblem={(each) => {
          problem = each;
        }}
      />,
    ),
  );
}
const button = (name: string) =>
  [...document.body.querySelectorAll("button")].find(
    (each) => each.textContent === name || each.getAttribute("aria-label") === name,
  );
const box = (name: string) =>
  [...document.body.querySelectorAll<HTMLLabelElement>("label")]
    .find((each) => each.textContent?.includes(name))
    ?.querySelector("input");
const click = (element: HTMLElement | null | undefined) =>
  act(async () => {
    if (!element) throw new Error("Nothing to click");
    element.click();
  });

test("the card asks for each review one at a time, and Update waits for them all", async () => {
  const w = world({ notes: review("notes", "Notes"), code: review("code", "Code") });
  w.hold();
  await show(w);
  expect(w.asked).toEqual(["notes"]);
  expect(document.body.textContent).toContain("Preparing…");
  expect(button("Update")?.disabled).toBe(true);
  await act(async () => w.release());
  expect(w.asked).toEqual(["notes", "code"]);
  expect(button("Update 1")?.disabled).toBe(true);
  await act(async () => w.release());
  expect(button("Update 2")?.disabled).toBe(false);
});

test("Update takes the ticked ones, discards the rest, and closes at once", async () => {
  const w = world({ notes: review("notes", "Notes"), code: review("code", "Code") });
  await show(w);
  await click(box("Code"));
  await click(button("Update 1"));
  expect(w.accepted).toEqual([["review-notes"]]);
  expect(w.discarded).toEqual(["review-code"]);
  expect(closed).toBe(1);
});

test("a review that fails shows why, can't be ticked and stops no other", async () => {
  const w = world({ notes: { message: "The host didn't answer" }, code: review("code", "Code") });
  await show(w);
  expect(document.body.textContent).toContain("The host didn't answer");
  const disabled = document.body.querySelector<HTMLInputElement>('input[aria-label="Notes"]');
  expect(disabled?.disabled).toBe(true);
  await click(button("Update 1"));
  expect(w.accepted).toEqual([["review-code"]]);
});

test("a folder that now holds another quark can't be ticked, and its copy goes", async () => {
  const w = world({ notes: { ...review("notes", "Notes"), kind: "install" } });
  await show(w, [notes]);
  expect(document.body.textContent).toContain(
    "This replaces the quark. Review it in Settings → Quarks.",
  );
  expect(w.discarded).toEqual(["review-notes"]);
  expect(button("Update")?.disabled).toBe(true);
});

test("allowed actions an update adds or removes show on its row", async () => {
  const w = world({
    notes: review("notes", "Notes", {
      permissionsAdded: [{ id: "run", title: "Run commands" }],
      permissionsRemoved: [{ id: "read", title: "Read files" }],
    }),
  });
  await show(w, [notes]);
  expect(document.body.textContent).toContain("Allowed actions added: Run commands");
  expect(document.body.textContent).toContain("Allowed actions removed: Read files");
});

test("Ask Matter to check the code names each ticked copy and its commit, and the card stays", async () => {
  const w = world({ notes: review("notes", "Notes"), code: review("code", "Code") });
  await show(w);
  await click(box("Code"));
  await click(button("Ask Matter to check the code"));
  expect(draft).toContain("/tmp/copy-notes");
  expect(draft).toContain("1".repeat(40));
  expect(draft).not.toContain("/tmp/copy-code");
  await click(box("Code"));
  await click(button("Ask Matter to check the code"));
  expect(draft).toContain("/tmp/copy-notes");
  expect(draft).toContain("/tmp/copy-code");
  expect(closed).toBe(0);
});

test("Cancel discards every review and closes", async () => {
  const w = world({ notes: review("notes", "Notes"), code: review("code", "Code") });
  await show(w);
  await click(button("Cancel"));
  expect(w.discarded.sort()).toEqual(["review-code", "review-notes"]);
  expect(closed).toBe(1);
});

test("a discard that fails keeps the card, says why, and Retry tries it again", async () => {
  const w = world({ notes: review("notes", "Notes") });
  let fail = true;
  const discard = w.quarks.discard;
  w.quarks.discard = async (id) => {
    if (fail) throw new Error("Couldn't delete it");
    await discard(id);
  };
  await show(w, [notes]);
  await click(button("Cancel"));
  expect(closed).toBe(0);
  expect(document.body.textContent).toContain("Couldn't delete it");
  fail = false;
  await click(button("Try again"));
  expect(closed).toBe(1);
});

test("a window that goes discards what it holds, and what arrives after it", async () => {
  const w = world({ notes: review("notes", "Notes"), code: review("code", "Code") });
  w.hold();
  await show(w);
  await act(async () => w.release());
  await act(async () => root.render(null));
  expect(w.discarded).toEqual(["review-notes"]);
  await act(async () => w.release());
  expect(w.discarded).toEqual(["review-notes", "review-code"]);
});

test("Matter refusing them says why", async () => {
  const w = world({ notes: review("notes", "Notes") });
  w.quarks.acceptUpdates = async () =>
    ({ ok: false, problem: { message: "This review is closed" } }) as never;
  await show(w, [notes]);
  await click(button("Update 1"));
  expect(problem?.message).toBe("This review is closed");
});

test("Update waits while Matter can't build, and the card says why", async () => {
  const w = world({ notes: review("notes", "Notes") });
  await show(w, [notes], `${TOOLS_WORDS} to install quarks.`);
  expect(button("Update 1")?.disabled).toBe(true);
  expect(document.body.textContent).toContain(`${TOOLS_WORDS} to install quarks.`);
});

test("updates waiting their turn count as more to build, not as Matter's own pass", () => {
  const shown = unwatchedInstalls(
    snapshot({ building: [building], waiting: ["notes", "code", "third"] }),
    [],
    new Set(),
  );
  expect(shown?.waiting).toBe(2);
  expect(shown?.pass).toBe(false);
});

/** Settings → Quarks on one mount, its quarks changing as Matter announces them. */
function panelWorld(first: QuarksSnapshot) {
  let current = first;
  let hear: ((quarks: QuarksSnapshot) => void) | undefined;
  let asked = 0;
  const quarks = {
    ...noQuarkChanges,
    snapshot: async () => current,
    subscribe: (listener: (value: QuarksSnapshot) => void) => {
      hear = listener;
      return () => {};
    },
    prepareUpdate: async (id: string) => ({
      ok: true as const,
      review: review(id, id === "notes" ? "Notes" : "Code"),
    }),
  };
  const counted = () => {
    asked++;
  };
  return {
    asked: () => asked,
    render: (asking: readonly string[] | undefined) =>
      act(async () =>
        root.render(
          <QuarksPanel
            quarks={quarks}
            openable={[]}
            down={{}}
            onOpen={() => {}}
            onAsk={() => {}}
            openExternal={() => {}}
            reviewUpdates={asking}
            onReviewingUpdates={counted}
          />,
        ),
      ),
    announce: (next: QuarksSnapshot) =>
      act(async () => {
        current = next;
        hear?.(next);
      }),
  };
}
const cardShown = () => document.body.textContent?.includes("Update 2 quarks?");

test("the mark's Review opens the card, and one that found nothing never blocks the next", async () => {
  const both = ["notes", "code"];
  const w = panelWorld(snapshot({ installed: [] }));
  await w.render(both);
  expect(w.asked()).toBe(1);
  expect(cardShown()).toBe(false);
  await w.render(undefined);
  await w.announce(snapshot({ installed: [notes, code] }));
  expect(cardShown()).toBe(false);
  await w.render(both);
  expect(w.asked()).toBe(2);
  expect(cardShown()).toBe(true);
  // Asked no more, closing it doesn't open it again.
  await w.render(undefined);
  await click(button("Cancel"));
  expect(cardShown()).toBe(false);
});

test("asked for one quark's update, the card reviews that one alone", async () => {
  const w = panelWorld(snapshot({ installed: [notes, code] }));
  await w.render(["code"]);
  expect(document.body.textContent).toContain("Update Code?");
  expect(cardShown()).toBe(false);
});

const snapshot = (over: Partial<QuarksSnapshot>): QuarksSnapshot => ({
  installed: [],
  building: [],
  failed: [],
  ...over,
});
const building = {
  id: "install-1",
  quark: "notes",
  title: "Notes",
  kind: "update",
  by: "updates",
  step: "building",
} as const;

test("a quark waits with an update until it builds; a failed check isn't one", () => {
  const { update: _none, ...plain } = code;
  const failing = { ...plain, updateProblem: { message: "No answer" } };
  expect(waitingUpdates(snapshot({ installed: [notes, failing] }))).toEqual([notes]);
  expect(waitingUpdates(snapshot({ installed: [notes], building: [building] }))).toEqual([]);
  expect(updatesLine(1)).toBe("1 quark update");
  expect(updatesLine(3)).toBe("3 quark updates");
});

test("updates taken together show under the mark, building and failed", () => {
  const failure = {
    id: "failure-1",
    source: code.source,
    quark: "code",
    title: "Code",
    kind: "update",
    by: "updates",
    reason: "It doesn't build",
    problem: { message: "It doesn't build" },
  } as const;
  const shown = unwatchedInstalls(
    snapshot({ building: [building], failed: [failure] }),
    [],
    new Set(),
  );
  expect(shown?.building).toEqual([building]);
  expect(shown?.failed).toEqual([failure]);
  expect(shown?.pass).toBe(false);
});

const rebuildFailure = (quark: string, title: string, kind: "rebuild" | "update" = "rebuild") =>
  ({
    id: `failure-${quark}`,
    source: {
      kind: "git",
      url: "https://example.org/quarks",
      ref: "main",
      path: quark,
      commit: "a".repeat(40),
      tree: "b".repeat(40),
    },
    quark,
    title,
    kind,
    by: kind === "rebuild" ? "matter" : "updates",
    reason: "Needs an update for this Matter",
    problem: { code: "QUARK_NEEDS_UPDATE", message: "Needs an update for this Matter" },
  }) as const;

test("a quark Matter couldn't build again offers its update when its marketplace has one; a failed update and one with none don't", () => {
  const { update: _none, ...plain } = quark("plain", "Plain");
  const shown = unwatchedInstalls(
    snapshot({
      installed: [notes, code, plain],
      failed: [
        rebuildFailure("notes", "Notes"),
        rebuildFailure("code", "Code", "update"),
        rebuildFailure("plain", "Plain"),
      ],
    }),
    [],
    new Set(),
  );
  expect(shown?.updatable).toEqual(["failure-notes"]);
});

async function showInstalls(failed: QuarksSnapshot["failed"]) {
  const asked: { update: string[][]; fix: string[] } = { update: [], fix: [] };
  const { update: _none, ...plain } = quark("plain", "Plain");
  const installs = unwatchedInstalls(
    snapshot({ installed: [notes, code, plain], failed }),
    [],
    new Set(),
  );
  if (!installs) throw new Error("Nothing to show");
  await act(async () =>
    root.render(
      <InstallCard
        installs={installs}
        drop={80}
        beside={null}
        onCancel={() => {}}
        onAskToFix={(failure) => asked.fix.push(failure.quark)}
        onUpdate={(ids) => asked.update.push(ids)}
        onDismiss={() => {}}
      />,
    ),
  );
  return asked;
}

test("the card's rows offer the update in place of Ask Matter, and two or more Update all", async () => {
  const asked = await showInstalls([
    rebuildFailure("notes", "Notes"),
    rebuildFailure("code", "Code"),
    rebuildFailure("plain", "Plain"),
  ]);
  expect(button("Ask Matter to fix Notes")).toBeUndefined();
  // Nothing started, so nothing says it couldn't: the row says it needs an update.
  expect(document.body.textContent).not.toContain("Couldn't start");
  expect(document.body.textContent).toContain("Needs an update for this Matter");
  await click(button("Update Notes"));
  await click(button("Update all"));
  expect(button("Ask Matter to fix Plain")).toBeUndefined();
  expect(asked).toEqual({ update: [["notes"], ["notes", "code"]], fix: [] });
});

test("the card hides while a window shows a dialog, and stays while the dialog's window is minimized, behind a tab or the workspace is away", async () => {
  const style = document.createElement("style");
  style.textContent = readFileSync(resolve("src/renderer/styles/waiting.css"), "utf8");
  document.head.append(style);
  await showInstalls([rebuildFailure("notes", "Notes")]);
  // A window as Matter's frame draws it: its body under a header, hidden while
  // it is minimized or behind another tab, in a workspace hidden while away.
  const workspace = document.createElement("div");
  const frame = document.createElement("div");
  const body = document.createElement("div");
  const sheets = document.createElement("div");
  frame.append(body, sheets);
  workspace.append(frame);
  document.body.append(workspace);
  const panel = { collapsed: false, width: undefined, resize: () => {}, present: () => () => {} };
  const sheet = createRoot(document.createElement("div"));
  await act(async () =>
    sheet.render(
      <WindowFrameContext.Provider
        value={{
          active: true,
          inSight: true,
          sidebar: panel,
          endPanel: panel,
          command: () => () => {},
          showActions: () => () => {},
          showAsk: () => () => {},
          dialogs: { body, layer: sheets },
        }}
      >
        <ModalBackdrop onClose={() => {}}>
          <ModalPanel width="narrow" aria-label="Update Notes?">
            <button type="button">Cancel</button>
            <button type="button">Update 1</button>
          </ModalPanel>
        </ModalBackdrop>
      </WindowFrameContext.Provider>,
    ),
  );
  const card = () =>
    getComputedStyle(
      document.querySelector(
        '[role="status"][aria-label="Updating your quarks for this Matter"]',
      ) as Element,
    ).display;
  expect(card()).toBe("none");
  // Tab from the dialog's last control wraps to its first: the hidden card takes no stop.
  const last = button("Update 1");
  await act(async () => {
    last?.focus();
    last?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  });
  expect(document.activeElement).toBe(button("Cancel"));
  frame.hidden = true;
  expect(card()).not.toBe("none");
  frame.hidden = false;
  workspace.hidden = true;
  expect(card()).not.toBe("none");
  workspace.hidden = false;
  expect(card()).toBe("none");
  await act(async () => sheet.unmount());
  expect(card()).not.toBe("none");
  // A dialog over all of Matter, as the updates' review is, hides it too.
  const page = createRoot(document.createElement("div"));
  await act(async () =>
    page.render(
      <ModalBackdrop onClose={() => {}}>
        <ModalPanel width="narrow" aria-label="Update 2 quarks?">
          <button type="button">Update 2</button>
        </ModalPanel>
      </ModalBackdrop>,
    ),
  );
  expect(card()).toBe("none");
  await act(async () => page.unmount());
  expect(card()).not.toBe("none");
  style.remove();
  workspace.remove();
});

test("installs that only report are one line beside the mark, opening to the card while the focus is in it; a failed one hangs as the card", async () => {
  const style = document.createElement("style");
  style.textContent = readFileSync(resolve("src/renderer/styles/waiting.css"), "utf8");
  document.head.append(style);
  const render = (over: Partial<QuarksSnapshot>) => {
    const installs = unwatchedInstalls(snapshot(over), [], new Set());
    if (!installs) throw new Error("Nothing to show");
    return act(async () =>
      root.render(
        <InstallCard
          installs={installs}
          drop={80}
          beside={null}
          onCancel={() => {}}
          onAskToFix={() => {}}
          onUpdate={() => {}}
          onDismiss={() => {}}
        />,
      ),
    );
  };
  const line = () =>
    [...document.body.querySelectorAll("button")].find(
      (each) => each.title === "Notes: Setting it up…",
    );
  const cardShows = () =>
    getComputedStyle(button("Cancel Notes")?.closest("section") as Element).display !== "none";
  await render({ building: [{ ...building, by: "agent" }] });
  expect(line()?.textContent).toBe("Notes: Setting it up…");
  expect(cardShows()).toBe(false);
  await act(async () => line()?.focus());
  expect(cardShows()).toBe(true);
  await act(async () => line()?.blur());
  expect(cardShows()).toBe(false);

  await render({
    building: [{ ...building, by: "agent" }],
    failed: [rebuildFailure("plain", "Plain")],
  });
  expect(line()).toBeUndefined();
  expect(cardShows()).toBe(true);
  style.remove();
});

test("the updates' review sits in Settings' window, so the conversation Ask Matter to check the code opens stays usable, the review and its copies kept", async () => {
  const w = world({ notes: review("notes", "Notes") });
  const frame = document.createElement("div");
  const body = document.createElement("div");
  const sheets = document.createElement("div");
  frame.append(body, sheets);
  // Matter's conversation, in another window of the page.
  const conversation = document.createElement("div");
  conversation.innerHTML = '<button type="button">Send</button>';
  document.body.append(frame, conversation);
  const panel = { collapsed: false, width: undefined, resize: () => {}, present: () => () => {} };
  let asked = "";
  await act(async () =>
    root.render(
      <WindowFrameContext.Provider
        value={{
          active: true,
          inSight: true,
          sidebar: panel,
          endPanel: panel,
          command: () => () => {},
          showActions: () => () => {},
          showAsk: () => () => {},
          dialogs: { body, layer: sheets },
        }}
      >
        <UpdatesCard
          updates={[notes]}
          quarks={w.quarks}
          openExternal={() => {}}
          onAsk={(text) => {
            asked = text;
          }}
          onClose={() => {}}
          onProblem={() => {}}
        />
      </WindowFrameContext.Provider>,
    ),
  );
  const dialog = () => document.body.querySelector('[role="dialog"][aria-labelledby]');
  expect(frame.contains(dialog())).toBe(true);
  await click(button("Ask Matter to check the code"));
  expect(asked).toContain("/tmp/copy-notes");
  expect(conversation.querySelector("button")?.closest("[inert]")).toBeNull();
  expect(dialog()?.textContent).toContain("Update Notes?");
  expect(w.discarded).toEqual([]);
  frame.remove();
  conversation.remove();
});

test("one row with an update has no Update all", async () => {
  await showInstalls([rebuildFailure("notes", "Notes"), rebuildFailure("plain", "Plain")]);
  expect(button("Update Notes")).toBeDefined();
  expect(button("Update all")).toBeUndefined();
});

async function showMenu(
  updates: number,
  onUpdates: () => void,
  onClose = () => {},
  status: { summary: ReturnType<typeof matterStatus>; heading: ReturnType<typeof headline> } = {
    summary: {
      items: [],
      tone: "ok",
      title: "All quarks running",
      issues: 0,
      changing: 0,
      worst: undefined,
      needUpdate: 0,
      changes: undefined,
    },
    heading: { line: "All quarks running", tone: "ok", attention: false },
  },
  onWaiting?: () => void,
) {
  await act(async () =>
    root.render(
      <ShellAtoms bridge={desktopBridge()}>
        <MatterMenu
          summary={status.summary}
          heading={status.heading}
          needs={{}}
          open={() => false}
          arrangement={"floating" as never}
          onArrangement={() => {}}
          onQuark={() => {}}
          onSetUp={() => {}}
          onSettings={() => {}}
          onMarketplace={() => {}}
          onConversation={() => {}}
          onActiveConversation={() => {}}
          onFarAsk={() => {}}
          onAddQuarks={() => {}}
          updates={updates}
          onUpdates={onUpdates}
          matterUpdates={[]}
          {...(onWaiting ? { onWaiting } : {})}
          close={onClose}
          onSearch={() => {}}
        />
      </ShellAtoms>,
    ),
  );
}

test("the menu's line says how many wait and opens them, closing the menu", async () => {
  let opened = 0;
  let closedMenu = 0;
  await showMenu(
    3,
    () => {
      opened++;
    },
    () => {
      closedMenu++;
    },
  );
  expect(document.body.textContent).toContain("3 quark updates");
  await click(button("Review 3 quark updates"));
  expect(opened).toBe(1);
  expect(closedMenu).toBe(1);
});

test("the menu says nothing of updates when none wait", async () => {
  await showMenu(0, () => {});
  expect(document.body.textContent).not.toContain("quark update");
});

/** A quark the person changed from one installed from a marketplace, whose original has an update. */
const { update: _plain, ...journal } = quark("journal", "Journal");
const changed: InstalledQuarkSummary = {
  ...journal,
  source: {
    kind: "folder",
    path: "/home/me/.matter/workshop/journal",
    upstream: { ...gitSource("0".repeat(40)), version: "1.2.0", title: "Journal" },
  },
  upstreamUpdate: { commit: "1".repeat(40), version: "1.3.0" },
};

test("a changed quark's update counts, and on the card only Matter's agent brings it in, the person's changes first", async () => {
  expect(
    waitingUpdates({ installed: [notes, changed], building: [], failed: [] }).map(
      (each) => each.id,
    ),
  ).toEqual(["notes", "journal"]);
  const w = world({ notes: review("notes", "Notes") });
  await show(w, [notes, changed]);
  // Nothing is prepared for it, and it has no tick to take.
  expect(w.asked).toEqual(["notes"]);
  expect(box("Journal")).toBeFalsy();
  expect(document.body.textContent).toContain("Choose which changes to take from the update.");
  // Only Notes has a box; installed already, it is trusted already, so no line says so.
  expect(document.body.querySelectorAll("input[type=checkbox]")).toHaveLength(1);
  expect(document.body.textContent).not.toContain("an app on your computer");
  expect(document.body.textContent).not.toContain("run as you");
  // Its row says from what to what, as the others do.
  expect(document.body.textContent).toContain("1.0.0 → 1.3.0");
  expect(button("Update 1")?.disabled).toBe(false);
  // Asking Matter's agent closes the card, and what it held goes.
  await click(button("Ask Matter to add Journal's update"));
  expect(draft).toContain("Bring the update of Journal (1.3.0) into my version");
  expect(draft).toContain("keep my changes unless I say otherwise");
  expect(closed).toBe(1);
  expect(w.discarded).toEqual(["review-notes"]);
});

test("a card of only changed quarks' updates reads as one, and its button asks Matter's agent", async () => {
  const w = world({});
  await show(w, [changed]);
  expect(document.body.textContent).toContain("Journal has an update");
  // Nothing to tick, and nothing installs from this card yet.
  expect(document.body.querySelectorAll("input[type=checkbox]")).toHaveLength(0);
  expect(document.body.textContent).not.toContain("an app on your computer");
  expect(document.body.textContent).not.toContain("Update Journal?");
  expect(button("Update")).toBeUndefined();
  await click(button("Ask Matter to add the update"));
  expect(draft).toContain("Bring the update of Journal (1.3.0) into my version");
  expect(closed).toBe(1);
});

test("the menu says Matter is updating its quarks while an off one is still being built again, the others done", async () => {
  const quark = (id: string): QuarkDescriptor => ({
    manifest: {
      id,
      title: id,
      version: "1.0.0",
      kit: "2026.11.30.05",
      icon: "icon.svg",
      description: id,
      operations: [],
    },
    installation: id,
    revision: "r1",
    enabled: true,
    status: "ready",
    run: "none",
    source: gitSource("0".repeat(40)),
  });
  const ignore = () => {};
  const summary = matterStatus(
    {
      quarks: [
        quark("Board"),
        {
          ...quark("Notes"),
          enabled: false,
          status: "unavailable",
          error: "Matter is building it again",
          rebuild: {},
        },
      ],
      hostStatus: "ready",
      permissions: { installations: {}, seeWindows: true },
    },
    {},
    ignore,
    ignore,
    ignore,
    ignore,
    { offered: new Set(), review: ignore },
  );
  await showMenu(0, ignore, undefined, { summary, heading: headline(summary, {}) });
  expect(
    document.body.querySelector(
      '[aria-label="Matter status: Updating your quarks for this Matter"]',
    ),
  ).not.toBeNull();
});

test("the menu offers updates on one line: quarks that need one lead it and review every update, else the count", async () => {
  const behind = (id: string): QuarkDescriptor => ({
    manifest: {
      id,
      title: id,
      version: "1.0.0",
      kit: "2026.11.30.05",
      icon: "icon.svg",
      description: id,
      operations: [],
    },
    installation: id,
    revision: "r1",
    enabled: true,
    status: "unavailable",
    error: "Needs an update for this Matter",
    rebuild: { failed: { code: "QUARK_NEEDS_UPDATE", message: "Needs an update for this Matter" } },
    source: gitSource("0".repeat(40)),
  });
  const ignore = () => {};
  const summary = matterStatus(
    {
      quarks: [behind("Board"), behind("Notes")],
      hostStatus: "ready",
      permissions: { installations: {}, seeWindows: true },
    },
    {},
    ignore,
    ignore,
    ignore,
    ignore,
    { offered: new Set(["Board", "Notes"]), review: ignore },
  );
  let opened = 0;
  const reviews = () =>
    [...document.body.querySelectorAll("button")].filter((each) => each.textContent === "Review");
  await showMenu(3, () => opened++, undefined, { summary, heading: headline(summary, {}) });
  expect(document.body.textContent).toContain("2 quarks need an update");
  expect(document.body.textContent).not.toContain(updatesLine(3));
  expect(reviews()).toHaveLength(1);
  await click(button(`Review ${updatesLine(3)}`));
  expect(opened).toBe(1);
  // None needs one: the count, as before, still one line.
  await showMenu(3, () => opened++);
  expect(document.body.textContent).toContain(updatesLine(3));
  expect(reviews()).toHaveLength(1);
  // Beside them, quarks made from a folder that need changes keep a line of their own.
  const folder = (id: string): QuarkDescriptor => ({
    ...behind(id),
    source: { kind: "folder", path: `/quarks/${id}` },
  });
  const asked: string[] = [];
  const mixed = matterStatus(
    {
      quarks: [behind("Board"), folder("Awesome"), folder("Crasher")],
      hostStatus: "ready",
      permissions: { installations: {}, seeWindows: true },
    },
    {},
    ignore,
    ignore,
    ignore,
    (problem) => asked.push(problem),
    { offered: new Set(["Board"]), review: ignore },
  );
  await showMenu(1, () => opened++, undefined, { summary: mixed, heading: headline(mixed, {}) });
  expect(document.body.textContent).toContain("Board needs an update");
  expect(reviews()).toHaveLength(1);
  await click(button("Ask Matter to fix it: 2 quarks need changes"));
  expect(asked).toEqual(["Awesome and Crasher need changes for this Matter"]);
  // Folder quarks alone lead the status line, saying it once; an answer waiting
  // takes the line, and they keep a line of their own.
  const folders = matterStatus(
    {
      quarks: [folder("Awesome"), folder("Crasher")],
      hostStatus: "ready",
      permissions: { installations: {}, seeWindows: true },
    },
    {},
    ignore,
    ignore,
    ignore,
    (problem) => asked.push(problem),
    { offered: new Set(), review: ignore },
  );
  const lines = () =>
    [...document.body.querySelectorAll("button")].filter(
      (each) => each.textContent === "Ask Matter to fix it",
    );
  await showMenu(0, ignore, undefined, { summary: folders, heading: headline(folders, {}) });
  expect(lines()).toHaveLength(1);
  await showMenu(
    0,
    ignore,
    undefined,
    {
      summary: folders,
      heading: { line: "Board is waiting for you", tone: "warn", attention: true },
    },
    ignore,
  );
  expect(lines()).toHaveLength(1);
  expect(button("Ask Matter to fix it: 2 quarks need changes")).toBeDefined();
});

test("a quark that installed but failed to start shows its own reason on the install card without saying Not updated", async () => {
  const failure = quarkStartFailed("Notes", {
    error: "Its saved data in notes.json was saved by a newer version.\nUpdate the quark.",
    detail: "STATE_UNREADABLE: newer version",
  });
  const problem = {
    code: failure.code,
    message: failure.message,
    guidance: failure.guidance,
    report: "STATE_UNREADABLE: newer version",
  };
  const reason = reasonFor("update", problem);
  expect(reason).toBe(failure.message);
  await showInstalls([
    {
      id: "failure-notes-start",
      quark: "notes",
      title: "Notes",
      kind: "update",
      by: "updates",
      source: notes.source,
      reason,
      problem,
    },
  ]);
  expect(document.body.textContent).toContain(
    "Notes installed, but didn't start: Its saved data in notes.json was saved by a newer version.",
  );
  expect(document.body.textContent).not.toContain("Not updated");
  expect(document.body.textContent).not.toContain("..");
  expect(document.body.textContent).not.toContain("STATE_UNREADABLE");
});

function QuarksPanel(props: React.ComponentProps<typeof Panel>) {
  return (
    <ShellAtoms bridge={desktopBridge({ quarks: props.quarks })}>
      <Panel {...props} />
    </ShellAtoms>
  );
}
