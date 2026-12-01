import * as Effect from "effect/Effect";
import { QuarkNeedsUpdateError } from "../src/installer/failures.ts";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { desktopBridge, installChannel, refused } from "./bridge-fixture.ts";
// @vitest-environment jsdom

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { installPreinstalledQuarks } from "../src/installer/preinstalled.ts";
import { readSourceText } from "../src/installer/sources.ts";
import { FolderChooserSheet } from "../src/renderer/FolderChooser.tsx";
import { MarketplaceWindow } from "../src/renderer/MarketplaceWindow.tsx";
import { QuarksPanel as Panel, TOOLS_WORDS } from "../src/renderer/QuarksPanel.tsx";
import { ReviewCard } from "../src/renderer/ReviewCard.tsx";
import { RemoveQuark } from "../src/renderer/settings/RemoveQuark.tsx";
import type {
  DesktopBridge,
  InstalledQuarkSummary,
  QuarkReview,
  QuarksSnapshot,
} from "../src/sdk/desktop.ts";
import { problemOf } from "../src/sdk/errors.ts";
import { runInstaller } from "./installer-services.ts";
import { snapshotOn } from "./quarks-snapshot.ts";
import { tempFolder } from "./temp-folder.ts";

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

test("a failed install of a quark Matter comes with shows in Settings in words, with what to do, and no code", async () => {
  const root = await tempFolder("preinstalled-settings");
  const directory = join(root, "preinstalled");
  await mkdir(directory);
  await writeFile(join(directory, "index.json"), JSON.stringify(["sample"]));
  const home = join(root, "home");
  const run = runInstaller(home);
  const [problem] = await run(installPreinstalledQuarks(directory));
  if (!problem?.code || !problem.guidance)
    throw new Error("The install didn't fail with a coded problem");
  await renderPanel(bridge(review, await snapshotOn(home, [problem])));
  const notice = document.body.querySelector('[role="alert"]');
  expect(notice?.textContent).toContain(problem.message);
  expect(notice?.textContent).toContain(problem.guidance);
  expect(notice?.textContent).not.toContain(problem.code);
});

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
function renderPanel(
  quarks: DesktopBridge["quarks"],
  down: Record<string, string> = {},
  onAsk: (draft?: string) => void = () => {},
) {
  return act(async () =>
    root.render(
      <QuarksPanel
        quarks={quarks}
        openable={[]}
        down={down}
        onOpen={() => {}}
        onAsk={onAsk}
        openExternal={(link) => opened.push(link)}
      />,
    ),
  );
}

test("a quark that stopped says why on its row, as its page does, where it said what it does", async () => {
  await renderPanel(bridge(review, { ...before, installed: [greeter] }), {
    greeter: "Greeter is unavailable: It stopped unexpectedly",
  });
  const row = named("Greeter")?.closest("li");
  expect(row?.textContent).toContain("Greeter is unavailable: It stopped unexpectedly");
  expect(row?.textContent).not.toContain("Greets whoever asks.");
});

test("kit preparation shows its wait and blocks builds while existing quarks stay manageable", async () => {
  let show: (snapshot: QuarksSnapshot) => void = () => {};
  const quarks = bridge(review, { ...before, kit: { status: "preparing" } });
  quarks.subscribe = (listener) => {
    show = listener;
    return () => {};
  };
  await renderPanel(quarks);
  expect(document.body.querySelector('[role="status"]')?.textContent).toContain(TOOLS_WORDS);
  expect(named("Install from folder…")?.disabled).toBe(true);
  expect(named("Update Greeter")?.disabled).toBe(true);
  expect(named("Greeter")?.getAttribute("aria-disabled")).toBeNull();
  await act(async () => show({ ...before, kit: { status: "ready" } }));
  expect(named("Install from folder…")?.disabled).toBe(false);
});

test("a failed kit shows its problem and recovery, never its code, without blocking existing quarks", async () => {
  await renderPanel(
    bridge(review, {
      ...before,
      kit: {
        status: "failed",
        problem: {
          code: "KIT_UNAVAILABLE",
          message: "Archive damaged",
          guidance: "Rebuild Matter, then restart it.",
        },
      },
    }),
  );
  expect(document.body.textContent).toContain("Archive damaged");
  expect(document.body.textContent).toContain("Rebuild Matter, then restart it.");
  expect(document.body.textContent).not.toContain("KIT_UNAVAILABLE");
  expect(named("Install from folder…")?.disabled).toBe(true);
  expect(named("Greeter")?.getAttribute("aria-disabled")).toBeNull();
});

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

test("a quark Matter's agent installs shows on the open page as it lands", async () => {
  const quarks = bridge(review, empty);
  let announce = (_: QuarksSnapshot) => {};
  quarks.subscribe = (listener) => {
    announce = listener;
    return () => {};
  };
  await renderPanel(quarks);
  expect(container.textContent).not.toContain("Greeter");

  // The agent builds in a folder: the row says what the quark does, not where it is.
  const built = {
    ...greeter,
    source: { kind: "folder" as const, path: "/Users/me/.matter/workshop/greeter" },
  };
  await act(async () => announce({ ...empty, installed: [built] }));
  expect(container.textContent).toContain("GreeterGreets whoever asks.");
  expect(container.textContent).not.toContain("workshop");
});

test("an install the agent started shows its step, and Cancel stops it until it installs", async () => {
  const quarks = bridge(review, empty);
  let announce = (_: QuarksSnapshot) => {};
  quarks.subscribe = (listener) => {
    announce = listener;
    return () => {};
  };
  const cancelled: string[] = [];
  quarks.cancelInstall = async (id) => {
    cancelled.push(id);
  };
  await renderPanel(quarks);
  const expenses = {
    id: "i1",
    quark: "expenses",
    title: "Expenses",
    kind: "install",
    by: "agent",
  } as const;
  await act(async () => announce({ ...empty, building: [{ ...expenses, step: "packages" }] }));
  const line = () => container.querySelector('[role="status"]');
  /** The line's words, beside its Cancel. */
  const said = () => line()?.querySelector("p")?.textContent;
  expect(said()).toContain("Expenses");
  const packages = said();
  await click(byText("Cancel"));
  expect(cancelled).toEqual(["i1"]);

  await act(async () => announce({ ...empty, building: [{ ...expenses, step: "installing" }] }));
  // The line follows the step.
  expect(said()).toContain("Expenses");
  expect(said()).not.toBe(packages);
  expect(byText("Cancel")).toBeNull();
});

test("an accepted review closes: the page shows its build, and a quark can still be turned off", async () => {
  const quarks = bridge(review);
  let announce = (_: QuarksSnapshot) => {};
  quarks.subscribe = (listener) => {
    announce = listener;
    return () => {};
  };
  quarks.accept = () => new Promise(() => {});
  const switched: [string, boolean][] = [];
  quarks.setEnabled = async (id, enabled) => {
    switched.push([id, enabled]);
    return { ok: true, quarks: before };
  };
  await renderPanel(quarks);
  await click(named("Update Greeter"));
  await click(inDialog("Update"));
  expect(dialog()).toBeNull();
  await act(async () =>
    announce({
      ...before,
      building: [
        {
          id: "i2",
          quark: "greeter",
          title: "Greeter",
          kind: "update",
          by: "person",
          step: "building",
        },
      ],
    }),
  );
  expect(container.querySelector('[role="status"]')?.textContent).toContain("Greeter");
  await click(named("Greeter"));
  expect(switched).toEqual([["greeter", false]]);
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

test("while an install from a folder builds, a quark can still be turned off, and no other install starts", async () => {
  const quarks = bridge(review);
  quarks.installFolder = () => new Promise(() => {});
  const switched: [string, boolean][] = [];
  quarks.setEnabled = async (id, enabled) => {
    switched.push([id, enabled]);
    return { ok: true, quarks: before };
  };
  await renderPanel(quarks);
  await click(named("Install from folder…"));
  expect(named("Setting it up…")?.disabled).toBe(true);
  expect(named("Update Greeter")?.disabled).toBe(true);
  await click(named("Greeter"));
  expect(switched).toEqual([["greeter", false]]);
  // The install still builds, and its button still says so.
  expect(named("Setting it up…")?.disabled).toBe(true);
});

test("a workshop problem keeps its own guidance and does not block kit installs", async () => {
  const quarks = bridge(review, {
    ...empty,
    kit: { status: "ready" },
    workshopProblem: {
      code: "EXAMPLES_OCCUPIED",
      message: "The examples folder is yours.",
      guidance: "Read examples in Matter's templates instead.",
    },
  });
  await renderPanel(quarks);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Read examples in Matter's templates instead.",
  );
  expect(named("Install from folder…")?.disabled).toBe(false);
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

test("on a phone, Remove's data folder opens Matter's chooser at its folder on the computer, and asks its desktop nothing", async () => {
  const quarks = bridge(review, { ...before, installed: [greeter] });
  const listed: (string | undefined)[] = [];
  shown.length = 0;
  await renderRemove(quarks, "greeter", () => {}, { listed });
  await click(byText("Remove…"));
  await click(inDialog("Show data folder"));
  const chooser = document.body.querySelector(".chooser-sheet");
  expect(chooser?.querySelector("h2")?.textContent).toBe("greeter on computer");
  expect(listed).toEqual(["/Users/me/.matter/quarks/greeter/.."]);
  expect(shown).toEqual([]);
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

test("a removal that ends after the person left its page takes them nowhere", async () => {
  const quarks = bridge(review, { ...before, installed: [greeter] });
  let answer!: () => void;
  quarks.remove = () =>
    new Promise((resolve) => {
      answer = () => resolve({ ok: true, quarks: empty });
    });
  let gone = 0;
  await renderRemove(quarks, "greeter", () => gone++);
  await click(byText("Remove…"));
  await click(inDialog("Remove"));
  await act(async () => root.render(null));
  await act(async () => answer());
  expect(gone).toBe(0);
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

test("person install failures retain their identity and recovery until removed from the snapshot", async () => {
  const failure: QuarksSnapshot["failed"][number] = {
    id: "failed-calendar",
    quark: "calendar",
    title: "Calendar",
    source: { kind: "folder", path: "/work/calendar" },
    kind: "install",
    by: "person",
    reason: "It could not build",
    problem: {
      message: "It could not build",
      guidance: "Repair its source",
      report: "/private/source",
    },
  };
  let publish: (value: QuarksSnapshot) => void = () => {};
  const quarks = bridge(review, { ...empty, failed: [failure] });
  quarks.subscribe = (listener) => {
    publish = listener;
    return () => {};
  };
  const requests: (string | undefined)[] = [];
  await renderPanel(quarks, {}, (draft) => requests.push(draft));
  expect(
    document.body.querySelector('[aria-label="Calendar installation failed"]')?.textContent,
  ).toContain("Calendar");
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("Repair its source");
  await click(byText("Ask Matter to fix it"));
  expect(requests).toEqual(["Calendar: It could not build. Can you find out why and fix it?"]);
  expect(document.body.textContent).not.toContain("/private/source");
  await act(async () => publish(empty));
  expect(document.body.textContent).not.toContain("It could not build");
});

test.each(["folder", "git"] as const)(
  "an older %s install keeps only the recovery its owner can do",
  async (kind) => {
    const source =
      kind === "folder"
        ? ({ kind, path: "/work/calendar" } as const)
        : ({
            kind,
            url: "https://example.org/quarks.git",
            ref: "main",
            path: "calendar",
            commit: "a".repeat(40),
            tree: "b".repeat(40),
          } as const);
    const problem = problemOf(
      QuarkNeedsUpdateError.of({}, "Fixture build output", {
        kind: kind === "folder" ? "folder" : "installed",
      }),
    );
    const failure: QuarksSnapshot["failed"][number] = {
      id: "older-calendar",
      quark: "calendar",
      title: "Calendar",
      kind: "install",
      by: "person",
      source,
      reason: problem.message,
      problem,
    };
    const drafts: (string | undefined)[] = [];
    await renderPanel(bridge(review, { ...empty, failed: [failure] }), {}, (draft) =>
      drafts.push(draft),
    );
    expect(
      document.body.querySelector('[aria-label="Calendar installation failed"]')?.textContent,
    ).toContain(problem.message);
    if (kind === "folder") {
      await click(byText("Ask Matter to fix it"));
      expect(drafts).toEqual([`Calendar: ${problem.message}. Can you find out why and fix it?`]);
    } else expect(byText("Ask Matter to fix it")).toBeNull();
  },
);

test("a person's failed install is dismissed from Settings, and stays dismissed as main says it again", async () => {
  const failure: QuarksSnapshot["failed"][number] = {
    id: "failed-calendar",
    quark: "calendar",
    title: "Calendar",
    source: { kind: "folder", path: "/work/calendar" },
    kind: "install",
    by: "person",
    reason: "It could not build",
    problem: { message: "It could not build" },
  };
  let publish: (value: QuarksSnapshot) => void = () => {};
  const quarks = bridge(review, { ...empty, failed: [failure] });
  quarks.subscribe = (listener) => {
    publish = listener;
    return () => {};
  };
  await renderPanel(quarks);
  const shown = () => document.body.querySelector('[aria-label="Calendar installation failed"]');
  expect(shown()).not.toBeNull();
  await click(document.body.querySelector('button[aria-label="Dismiss Calendar"]'));
  expect(shown()).toBeNull();
  await act(async () => publish({ ...empty, failed: [{ ...failure }] }));
  expect(shown()).toBeNull();
});

test("the person's next attempt shows its failure though the same failure was dismissed", async () => {
  const failure: QuarksSnapshot["failed"][number] = {
    id: "failed-calendar",
    quark: "calendar",
    title: "Calendar",
    source: { kind: "folder", path: "/work/calendar" },
    kind: "install",
    by: "person",
    reason: "It could not build",
    problem: { message: "It could not build" },
  };
  let publish: (value: QuarksSnapshot) => void = () => {};
  const quarks = bridge(review, { ...empty, failed: [failure] });
  quarks.subscribe = (listener) => {
    publish = listener;
    return () => {};
  };
  // Tried again, it fails the same way: the installer keeps the failure's ID.
  quarks.installFolder = async () => {
    publish({ ...empty, failed: [{ ...failure }] });
    return { ok: false, problem: failure.problem, failureId: failure.id };
  };
  await renderPanel(quarks);
  const shown = () => document.body.querySelector('[aria-label="Calendar installation failed"]');
  await click(document.body.querySelector('button[aria-label="Dismiss Calendar"]'));
  expect(shown()).toBeNull();
  await click(named("Install from folder…"));
  expect(shown()).not.toBeNull();
});

test("an install response owned by the snapshot shows once and clears only with that snapshot", async () => {
  const failure: QuarksSnapshot["failed"][number] = {
    id: "calendar-failure",
    quark: "calendar",
    title: "Calendar",
    source: { kind: "folder", path: "/work/calendar" },
    kind: "install",
    by: "person",
    reason: "Could not build",
    problem: { code: "QUARK_BUILD_FAILED", message: "Could not build" },
  };
  let publish: (value: QuarksSnapshot) => void = () => {};
  const quarks = bridge(review, empty);
  quarks.subscribe = (listener) => {
    publish = listener;
    return () => {};
  };
  quarks.installFolder = async () => {
    publish({ ...empty, failed: [failure] });
    return { ok: false, problem: failure.problem, failureId: failure.id };
  };
  await renderPanel(quarks);
  await click(named("Install from folder…"));
  expect(document.body.textContent?.split("Could not build")).toHaveLength(2);
  expect(buttons().filter((button) => button.textContent === "Ask Matter to fix it")).toHaveLength(
    1,
  );
  await act(async () => publish(empty));
  expect(document.body.textContent).not.toContain("Could not build");
});

test("a missing picked folder shows plain recovery and keeps technical details off the panel", async () => {
  const folder = join(await tempFolder("missing-panel"), "gone");
  const problem = await Effect.runPromise(readSourceText(folder)).then(() => {
    throw new Error("Expected missing folder");
  }, problemOf);
  const quarks = bridge(review, empty);
  quarks.installFolder = async () => ({ ok: false, problem });
  await renderPanel(quarks);
  await click(named("Install from folder…"));
  const alert = document.body.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("The chosen folder is unavailable.");
  expect(alert?.textContent).toContain("Choose again.");
  expect(alert?.textContent).not.toContain(folder);
  expect(alert?.textContent).not.toContain("absolute path");
  await click(named("Install from folder…"));
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("Choose again.");
});

/** Remove on a quark's page, in Matter's window on its computer, or in a
 * browser on another device (`phone`), where Matter's chooser lists `listed`. */
function renderRemove(
  quarks: DesktopBridge["quarks"],
  quarkId: string,
  onRemoved = () => {},
  phone?: { listed: (string | undefined)[] },
) {
  const computer = desktopBridge({
    quarks,
    inApp: !phone,
    showInFolder: async (path) => {
      shown.push(path);
    },
    folders: {
      list: async ({ path }) => {
        phone?.listed.push(path);
        return {
          path: "/Users/me/.matter/quarks",
          parent: "/Users/me/.matter",
          home: "/Users/me",
          separator: "/",
          entries: [{ name: "greeter", path: "/Users/me/.matter/quarks/greeter", kind: "folder" }],
        };
      },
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
        <FolderChooserSheet />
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

test("Settings and Marketplace share installs, and a newer push clears a failed first read", async () => {
  const main = installChannel(async () => {
    throw refused("Initial read failed");
  });
  const bridge = desktopBridge({ quarks: main.quarks });
  await act(async () =>
    root.render(
      <ShellAtoms bridge={bridge}>
        <Panel
          quarks={main.quarks}
          openable={[]}
          down={{}}
          onOpen={() => {}}
          onAsk={() => {}}
          openExternal={() => {}}
        />
        <MarketplaceWindow
          marketplaces={bridge.marketplaces}
          quarks={main.quarks}
          platform="linux"
          onOpen={() => {}}
          onAsk={() => {}}
          openExternal={() => {}}
        />
      </ShellAtoms>,
    ),
  );
  expect(main.listening()).toBe(1);
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
    "Initial read failed",
  );
  await act(async () => main.push(before));
  expect(document.body.textContent).toContain("Greeter");
  expect(document.body.textContent).not.toContain("Initial read failed");
});

/** Matter's page, which outlives its windows: Settings → Quarks (`panels`
 * of them), a quark's Remove, or nothing open, as `showing` says. */
function renderPage(
  quarks: DesktopBridge["quarks"],
  showing: { panels?: number; remove?: string },
) {
  const page = desktopBridge({ quarks });
  return act(async () =>
    root.render(
      <ShellAtoms bridge={page}>
        {["Settings", "another Settings"].slice(0, showing.panels ?? 0).map((window) => (
          <Panel
            key={window}
            quarks={quarks}
            openable={[]}
            down={{}}
            onOpen={() => {}}
            onAsk={() => {}}
            openExternal={() => {}}
          />
        ))}
        {showing.remove && (
          <RemoveQuark
            quarkId={showing.remove}
            bridge={{ quarks, machine: "darwin" }}
            onRemoved={() => {}}
            onAskToFix={() => {}}
          />
        )}
      </ShellAtoms>,
    ),
  );
}

test("an install from a folder outlives Settings: opened again, it shows its wait, and its failure once main says it", async () => {
  const quarks = bridge(review, { ...before, installed: [greeter] });
  let answer!: (change: Awaited<ReturnType<DesktopBridge["quarks"]["installFolder"]>>) => void;
  quarks.installFolder = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  await renderPage(quarks, { panels: 1 });
  await click(named("Install from folder…"));
  await renderPage(quarks, {});
  await renderPage(quarks, { panels: 1 });
  expect(named("Setting it up…")?.disabled).toBe(true);
  await renderPage(quarks, {});
  await act(async () =>
    answer({ ok: false, problem: { message: "Matter couldn't open the file picker." } }),
  );
  await renderPage(quarks, { panels: 1 });
  expect(named("Install from folder…")?.disabled).toBe(false);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Matter couldn't open the file picker.",
  );
});

test("two windows asking the same change at once ask main once, and both show it waiting", async () => {
  const quarks = bridge(review, { ...before, installed: [greeter] });
  let installs = 0;
  quarks.installFolder = () => {
    installs += 1;
    return new Promise(() => {});
  };
  const removals: string[] = [];
  quarks.remove = (target) => {
    removals.push(target.id);
    return new Promise(() => {});
  };
  await renderPage(quarks, { panels: 2 });
  const [first] = buttons().filter(
    (each) => each.getAttribute("aria-label") === "Install from folder…",
  );
  await click(first ?? null);
  expect(
    buttons().filter((each) => each.getAttribute("aria-label") === "Setting it up…"),
  ).toHaveLength(2);
  expect(installs).toBe(1);
  // Remove asked on its page, and again on the same page drawn anew meanwhile.
  await renderPage(quarks, { remove: "greeter" });
  await click(byText("Remove…"));
  await click(inDialog("Remove"));
  await renderPage(quarks, {});
  await renderPage(quarks, { remove: "greeter" });
  expect(byText("Removing…")).not.toBeNull();
  expect(removals).toEqual(["greeter"]);
});

test("a removal refused after the person left its page says why when they come back to it", async () => {
  const quarks = bridge(review, { ...before, installed: [greeter] });
  let answer!: () => void;
  quarks.remove = () =>
    new Promise((resolve) => {
      answer = () => resolve({ ok: false, problem: { message: "Greeter is still running." } });
    });
  await renderPage(quarks, { remove: "greeter" });
  await click(byText("Remove…"));
  await click(inDialog("Remove"));
  await renderPage(quarks, {});
  await act(async () => answer());
  await renderPage(quarks, { remove: "greeter" });
  expect(byText("Remove…")).not.toBeNull();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Greeter is still running.",
  );
});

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

test("a removal's failure that comes after the person left doesn't show on a replacement installation with the same ID", async () => {
  const quarks = bridge(review, { ...before, installed: [greeter] });
  let answer!: () => void;
  quarks.remove = () =>
    new Promise((resolve) => {
      answer = () =>
        resolve({ ok: false, problem: { message: "The old installation can't stop." } });
    });
  const push = pushing(quarks);
  await renderPage(quarks, { remove: "greeter" });
  await click(byText("Remove…"));
  await click(inDialog("Remove"));
  await renderPage(quarks, {});
  await push({ ...before, installed: [replacement] });
  await act(async () => answer());
  await renderPage(quarks, { remove: "greeter" });
  expect(container.textContent).toContain("Remove New Greeter");
  expect(byText("Remove…")).not.toBeNull();
  expect(container.textContent).not.toContain("The old installation can't stop.");
});
