// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { QuarkProblem } from "../src/renderer/QuarkProblem.tsx";
import { QuarkUpdateNotice } from "../src/renderer/QuarkUpdate.tsx";
import type {
  DesktopBridge,
  InstalledQuarkSummary,
  QuarkReview,
  QuarksSnapshot,
} from "../src/sdk/desktop.ts";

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
const source = {
  kind: "git",
  url,
  ref: "main",
  path: "greeter",
  commit,
  tree: "c".repeat(40),
} as const;
const greeter: InstalledQuarkSummary = {
  id: "greeter",
  installation: "installation-greeter",
  title: "Greeter",
  version: "1.0.0",
  summary: "Greets whoever asks.",
  enabled: true,
  revision: "a".repeat(64),
  source: { ...source, commit: "0".repeat(40), tree: "b".repeat(40) },
  dataFolder: "/Users/me/.matter/quarks/greeter",
};
const outdated = { ...greeter, update: { commit } };
const review: QuarkReview = {
  id: "review-1",
  kind: "update",
  folder: "/tmp/matter-source-greeter/quark",
  quark: { id: "greeter", title: "Greeter", version: "1.1.0", summary: "Greets whoever asks." },
  source,
  permissions: [],
};

/** Matter's quarks bridge, whose update installs as `accepted` answers. */
function quarks(accepted: Awaited<ReturnType<DesktopBridge["quarks"]["accept"]>>) {
  const refused = async () => ({ ok: false as const, problem: { message: "Not here" } });
  return {
    snapshot: async () => ({ installed: [outdated], building: [], failed: [] }),
    subscribe: () => () => {},
    cancelInstall: async () => {},
    refresh: async () => ({ installed: [outdated], building: [], failed: [] }),
    installFolder: async () => null,
    setEnabled: refused,
    restart: refused,
    startAgain: refused,
    prepareUpdate: async () => ({ ok: true as const, review }),
    accept: async () => accepted,
    discard: async () => {},
    acceptUpdates: refused,
    remove: refused,
  } satisfies DesktopBridge["quarks"];
}

/** What the page asked Matter's agent, as the conversation's draft. */
let asked = "";
async function show(
  snapshot: QuarksSnapshot,
  bridge: DesktopBridge["quarks"] = quarks({ ok: true, quarks: snapshot }),
) {
  await act(async () =>
    root.render(
      <QuarkUpdateNotice
        quarkId="greeter"
        snapshot={snapshot}
        quarks={bridge}
        openExternal={() => {}}
        onAsk={(draft) => {
          asked = draft;
        }}
      />,
    ),
  );
}
const button = (text: string) =>
  [...document.body.querySelectorAll("button")].find((each) => each.textContent === text) ?? null;
async function click(text: string) {
  const found = button(text);
  if (!found) throw new Error(`No ${text} button`);
  await act(async () => found.click());
}
const dialog = () => document.body.querySelector('[role="dialog"]');

test("a quark's page offers its update, reviewed on the card Settings → Quarks shows", async () => {
  await show({ installed: [greeter], building: [], failed: [] });
  expect(button("Update…")).toBeNull();

  await show({ installed: [outdated], building: [], failed: [] });
  await click("Update…");
  expect(dialog()?.textContent).toContain("Greeter");
  // Matter's agent can read the code first; the card waits for the person.
  await click("Ask Matter to check the code");
  expect(asked).toContain(review.folder);
  expect(dialog()).not.toBeNull();
  await click("Update");
  expect(dialog()).toBeNull();
});

test("an update building shows how far it got, in place of the offer", async () => {
  await show({
    installed: [outdated],
    building: [
      {
        id: "install-1",
        quark: "greeter",
        title: "Greeter",
        kind: "update",
        by: "person",
        step: "building",
      },
    ],
    failed: [],
  });
  expect(button("Update…")).toBeNull();
  expect(container.querySelector('[role="status"]')?.textContent).toContain("Greeter");
});

test("an update that doesn't build says so plainly, hands it to Matter's agent, and never shows the report", async () => {
  const report = "src/index.ts(3,7): error TS2307: Cannot find module '@matter/infra'.";
  await show(
    { installed: [outdated], building: [], failed: [] },
    quarks({
      ok: false,
      problem: { code: "QUARK_BUILD_FAILED", message: "The quark doesn't build", report },
    }),
  );
  await click("Update…");
  await click("Update");
  expect(container.textContent).not.toContain("TS2307");
  expect(container.querySelector("details")).toBeNull();
  asked = "";
  await click("Ask Matter to fix it");
  expect(asked).not.toBe("");
  expect(asked).not.toContain("TS2307");
});

test("a failure the person can act on reads as it is", async () => {
  const problem = {
    code: "PROVIDER_MISSING",
    message: "It needs Infrastructure",
    guidance: "Update Infrastructure first",
  };
  await act(async () => root.render(<QuarkProblem problem={problem} />));
  expect(container.querySelector("details")).toBeNull();
  expect(container.textContent).toContain(problem.message);
  expect(container.textContent).toContain(problem.guidance);
});

test("a review whose window closes on its card is discarded, as Cancel does", async () => {
  const discarded: string[] = [];
  const bridge = {
    ...quarks({ ok: true, quarks: { installed: [outdated], building: [], failed: [] } }),
    discard: async (id: string) => {
      discarded.push(id);
    },
  };
  await show({ installed: [outdated], building: [], failed: [] }, bridge);
  await click("Update…");
  expect(dialog()).not.toBeNull();
  await act(async () => root.render(null));
  expect(discarded).toEqual([review.id]);
});

test("a review that arrives after its window closed is discarded, never left behind", async () => {
  const discarded: string[] = [];
  let arrive = () => {};
  const bridge = {
    ...quarks({ ok: true, quarks: { installed: [outdated], building: [], failed: [] } }),
    // The fetch is slow: the window closes before it ends.
    prepareUpdate: () =>
      new Promise<{ ok: true; review: QuarkReview }>((resolve) => {
        arrive = () => resolve({ ok: true, review });
      }),
    discard: async (id: string) => {
      discarded.push(id);
    },
  };
  await show({ installed: [outdated], building: [], failed: [] }, bridge);
  await click("Update…");
  await act(async () => root.render(null));
  expect(discarded).toEqual([]);
  await act(async () => arrive());
  expect(discarded).toEqual([review.id]);
});

test("Cancel waits on the card for its review's discard; one that fails says why there, and Retry closes it", async () => {
  let answer = { resolve: () => {}, reject: (_: Error) => {} };
  const bridge = {
    ...quarks({ ok: true, quarks: { installed: [outdated], building: [], failed: [] } }),
    discard: () =>
      new Promise<void>((resolve, reject) => {
        answer = { resolve, reject };
      }),
  };
  await show({ installed: [outdated], building: [], failed: [] }, bridge);
  await click("Update…");
  await click("Cancel");
  // The card stays while its copy goes, and nothing installs from it meanwhile.
  expect(button("Closing…")?.disabled).toBe(true);
  expect(button("Update")?.disabled).toBe(true);
  await act(async () => answer.reject(new Error("The review's folder is in use")));
  expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(
    "The review's folder is in use",
  );
  expect(button("Update")?.disabled).toBe(true);
  await click("Try again");
  expect(button("Closing…")?.disabled).toBe(true);
  await act(async () => answer.resolve());
  expect(dialog()).toBeNull();
});

test("an accepted review is its install's: closing its window while it builds discards nothing", async () => {
  const discarded: string[] = [];
  const bridge = {
    ...quarks({ ok: true, quarks: { installed: [outdated], building: [], failed: [] } }),
    accept: () => new Promise<never>(() => {}),
    discard: async (id: string) => {
      discarded.push(id);
    },
  };
  await show({ installed: [outdated], building: [], failed: [] }, bridge);
  await click("Update…");
  await click("Update");
  expect(dialog()).toBeNull();
  await act(async () => root.render(null));
  expect(discarded).toEqual([]);
});

test("a quark whose source couldn't be checked says why on its page", async () => {
  const problem = {
    code: "GIT_UNREACHABLE",
    message: "The host didn't answer",
    guidance: "Check the network",
  };
  await show({ installed: [{ ...greeter, updateProblem: problem }], building: [], failed: [] });
  expect(button("Update…")).toBeNull();
  expect(container.textContent).toContain(problem.message);
  expect(container.textContent).toContain(problem.guidance);
});

test("a changed quark's original's update asks Matter's agent to add it", async () => {
  const changed: InstalledQuarkSummary = {
    ...greeter,
    source: {
      kind: "folder",
      path: "/home/me/.matter/workshop/greeter",
      upstream: { ...source, version: "1.2.0", title: "Greeter" },
    },
    upstreamUpdate: { commit, version: "1.3.0" },
  };
  let draft = "";
  const bridge = quarks({ ok: false, problem: { message: "Not here" } });
  await act(async () =>
    root.render(
      <QuarkUpdateNotice
        quarkId="greeter"
        snapshot={{ installed: [changed], building: [], failed: [] }}
        quarks={bridge}
        openExternal={() => {}}
        onAsk={(text) => {
          draft = text;
        }}
      />,
    ),
  );
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    "Greeter has an update",
  );
  expect(container.textContent).toContain("Choose which changes to take from the update.");
  // No plain update: it would replace the person's change.
  expect(container.textContent).not.toContain("Update…");
  const ask = [...container.querySelectorAll("button")].find(
    (each) => each.getAttribute("aria-label") === "Ask Matter to add Greeter's update",
  );
  await act(async () => ask?.click());
  expect(draft).toContain("Bring the update of Greeter (1.3.0) into my version.");
  // In the person's own words, never Matter's ID for the quark.
  expect(draft).not.toContain("(quark greeter)");
});
