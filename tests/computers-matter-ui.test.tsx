// @vitest-environment jsdom
import * as Schema from "effect/Schema";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentBridge, AgentRequest } from "../src/agent/bridge.ts";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import type { Connection } from "../src/renderer/connections.ts";
import { publishedEntries } from "../src/renderer/palette/published.ts";
import { started } from "../src/renderer/window-area.ts";
import type { ConfirmationRequest, ConfirmationResolution } from "../src/sdk/confirmations.ts";
import type { MatterState, QuarkDescriptor, QuarkUiModule } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { defineUi } from "../src/sdk/ui.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";
import { keptDraft } from "../src/ui/conversation/kept-drafts.ts";
import { intoDraft, quotesIn, withChips } from "../src/ui/conversation/outbox.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { conversationPlace } from "../src/ui/conversation/place.ts";
import { agentBridge, desktopBridge, noConversation } from "./bridge-fixture.ts";
import { HERE, quarkWindow } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

const STUDIO = "00000000-0000-4000-8000-0000000000aa";
const MATTER = { kind: "matter" } as const;

const views = defineViews({ board: { title: "Board", params: Schema.Struct({}) } });
const boardUi: QuarkUiModule = {
  default: defineUi({ views, components: { board: () => <p>The board</p> } }),
};
const board = (installation: string): QuarkDescriptor => ({
  manifest: {
    id: "board",
    title: "Board",
    version: "1.0.0",
    kit: "2026.11.30.05",
    backend: { entry: "matter/backend.mjs" },
    renderer: "ui.js",
    window: { width: 600, height: 400 },
    icon: "icon.svg",
    views: viewsManifest(views),
    description: "A board for tests.",
    operations: [],
  },
  installation,
  revision: "r1",
  enabled: true,
  status: "ready",
  run: 1,
  source: { kind: "folder", path: "/quarks/board" },
  rendererUrl: "/quarks/board/ui.js?revision=r1",
});

/** A computer's Matter with Board: the requests it holds, what answers reach
 * it, and what its agents are asked. */
function computer(id: string, name: string, quark: QuarkDescriptor, said: readonly string[] = []) {
  const answers: ConfirmationResolution[] = [];
  const asked: AgentRequest[] = [];
  const listeners = new Set<(requests: ConfirmationRequest[]) => void>();
  const state: MatterState = {
    quarks: [quark],
    permissions: { installations: {}, seeWindows: true },
    hostStatus: "ready",
  };
  const matter: DesktopBridge = desktopBridge({
    computer: { id, name, icon: "desktop" },
    state: async () => state,
    confirmations: {
      snapshot: async () => [],
      subscribe(next) {
        listeners.add(next);
        return () => listeners.delete(next);
      },
      resolve: async (answer) => {
        answers.push(answer);
        return { ok: true };
      },
    },
  });
  const agent: AgentBridge = agentBridge({
    request: async (request) => {
      asked.push(request);
      return { ok: true };
    },
    // Its Matter conversation, with the person's messages `said` in it.
    ...(said.length
      ? {
          conversation: {
            ...noConversation,
            snapshot: async () =>
              ({
                ok: true,
                address: MATTER,
                snapshot: {
                  seq: 1,
                  state: { engine: "claude", status: "idle", options: [] },
                  entries: said.map((text, at) => ({ kind: "user", id: `m${at}`, text, at })),
                },
                asks: { approvals: [], questions: [] },
              }) as never,
            request: async () => ({ ok: true }) as never,
            news: () => () => {},
          },
        }
      : {}),
  });
  return {
    matter,
    agent,
    answers,
    asked,
    push: (requests: ConfirmationRequest[]) =>
      act(async () => {
        for (const listener of listeners) listener(requests);
      }),
  };
}

/** The Studio, reached from the Mac's own window. */
const reached = (studio: ReturnType<typeof computer>): Connection => ({
  computer: studio.matter.computer,
  matter: studio.matter,
  agent: studio.agent,
  base: `/computers/${STUDIO}`,
  state: { kind: "live" },
});

const deploy = (askedAt: number): ConfirmationRequest => ({
  id: "deploy",
  title: "Deploy the site?",
  rows: [],
  confirmLabel: "Deploy",
  requester: { id: "board", installation: "board", title: "Board" },
  askedAt,
});

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  forgetConversations();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const card = () =>
  document.querySelector<HTMLElement>('[role="dialog"][aria-label="Waiting for you"]');
const buttonIn = (scope: ParentNode | null | undefined, label: string) =>
  [...(scope?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (button) => button.getAttribute("aria-label") === label || button.textContent === label,
  ) ?? null;
const armed = () => act(async () => vi.advanceTimersByTime(700));
const windows = () => [...container.querySelectorAll<HTMLElement>('[role="dialog"]')];

test("a request from each computer shows once on the card, names its computer, and its answer reaches only that computer, the other's window in front", async () => {
  const mac = computer(HERE, "mac", board("board-mac"));
  const studio = computer(STUDIO, "studio", board("board-studio"));
  // The Studio's Board is the window in front.
  saveArea(started([quarkWindow("board", 1, STUDIO)]));
  await act(async () =>
    root.render(
      <MatterApp
        bridge={mac.matter}
        agentBridge={mac.agent}
        elsewhere={[reached(studio)]}
        loadQuark={async () => boardUi}
      />,
    ),
  );
  await act(async () => {});
  // Both computers hold a request of the same ID.
  await mac.push([deploy(1)]);
  await studio.push([deploy(2)]);
  expect(card()?.querySelector('[role="status"]')?.textContent).toBe("1 of 2");
  expect(card()?.querySelector(".waiting-who")?.textContent).toContain("·\u00a0mac");
  await armed();
  await act(async () => buttonIn(card(), "Deploy")?.click());
  expect(mac.answers).toEqual([{ id: "deploy", decision: "confirmed" }]);
  expect(studio.answers).toEqual([]);
  await mac.push([]);
  expect(card()?.querySelector('[role="status"]')).toBeNull();
  expect(card()?.querySelector(".waiting-who")?.textContent).toContain("·\u00a0studio");
  await armed();
  await act(async () => buttonIn(card(), "Deploy")?.click());
  expect(studio.answers).toEqual([{ id: "deploy", decision: "confirmed" }]);
  expect(mac.answers).toHaveLength(1);
});

test("two computers' Matter conversations never share a draft, an outbox or a reading place", () => {
  intoDraft(HERE, MATTER, "For the Mac");
  intoDraft(STUDIO, MATTER, "For the Studio");
  expect(keptDraft(HERE, MATTER).text).toBe("For the Mac");
  expect(keptDraft(STUDIO, MATTER).text).toBe("For the Studio");
  withChips(STUDIO, MATTER, [
    { kind: "quote", id: "q", quote: { kind: "text", title: "Note", text: "Look" } },
  ]);
  expect([quotesIn(HERE, MATTER), quotesIn(STUDIO, MATTER)]).toEqual([0, 1]);
  expect(conversationPlace(HERE, MATTER)).not.toBe(conversationPlace(STUDIO, MATTER));
});

test("Matter's conversation opens on this computer even with another computer's window in front, and runs where its head's choice says", async () => {
  const mac = computer(HERE, "mac", board("board-mac"));
  const studio = computer(STUDIO, "studio", board("board-studio"));
  saveArea(started([quarkWindow("board", 1, STUDIO)]));
  await act(async () =>
    root.render(
      <MatterApp
        bridge={mac.matter}
        agentBridge={mac.agent}
        elsewhere={[reached(studio)]}
        loadQuark={async () => boardUi}
      />,
    ),
  );
  await act(async () => {});
  // Ask Matter, the Studio's Board in front: opens on the Mac (this computer).
  const mark = container.querySelector<HTMLElement>(
    'button[aria-haspopup="menu"][aria-label^="Matter"]',
  );
  await act(async () => mark?.click());
  await act(async () => buttonIn(document, "Ask Matter")?.click());
  await act(async () => {});
  const opened = (asked: AgentRequest[]) => asked.filter((each) => each.type === "open").length;
  expect(opened(mac.asked)).toBe(1);
  expect(opened(studio.asked)).toBe(0);
  const conversation = windows().find((each) => each.querySelector(".conversation-window"));
  const choice = conversation?.querySelector<HTMLElement>('button[aria-label^="Computer: "]');
  expect(choice?.getAttribute("aria-label")).toBe("Computer: mac");
  // Chosen in its head, the Studio's conversation shows in its place.
  await act(async () => choice?.click());
  const studioRow = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
    (row) => row.textContent?.startsWith("studio"),
  );
  await act(async () => studioRow?.click());
  await act(async () => {});
  expect(opened(mac.asked)).toBe(1);
  expect(opened(studio.asked)).toBe(1);
});

test("search holds each computer's published entries, each named by its computer while there are several, opened and run there", () => {
  const index = {
    quark: "board",
    installation: "board-mac",
    revision: "r1",
    generation: 1,
    entries: [
      { id: "today", title: "Today", kind: "Card", target: { kind: "place", view: "board" } },
      {
        id: "tidy",
        title: "Tidy",
        kind: "Action",
        target: { kind: "operation", operation: "tidy" },
      },
    ],
  } as const;
  const on = (computer: string, name: string | undefined) =>
    publishedEntries([index], [board(`board-${computer}`)], { computer, name });
  const both = [...on(HERE, "mac"), ...on(STUDIO, "studio")];
  expect(new Set(both.map((entry) => entry.id)).size).toBe(4);
  expect(both.map((entry) => entry.owner)).toEqual([
    "Board · mac",
    "Board · mac",
    "Board · studio",
    "Board · studio",
  ]);
  expect(both.map((entry) => entry.actions?.[0]?.target)).toMatchObject([
    { kind: "place", computer: HERE },
    { kind: "operation", computer: HERE },
    { kind: "place", computer: STUDIO },
    { kind: "operation", computer: STUDIO },
  ]);
  // With one computer, nothing names it.
  expect(on(HERE, undefined).map((entry) => entry.owner)).toEqual(["Board", "Board"]);
});

test("search's Settings for a quark that doesn't run on one of two computers opens Settings at that computer, on its page", () => {
  const index = {
    quark: "board",
    installation: "board-mac",
    revision: "r1",
    generation: 1,
    entries: [
      { id: "today", title: "Today", kind: "Card", target: { kind: "place", view: "board" } },
    ],
  } as const;
  const stopped = (computer: string, name: string) =>
    publishedEntries([index], [{ ...board(`board-${computer}`), status: "failed" }], {
      computer,
      name,
    });
  const both = [...stopped(HERE, "mac"), ...stopped(STUDIO, "studio")];
  expect(both.map((entry) => entry.actions.map((action) => action.target))).toEqual([
    [{ kind: "settings", target: { quark: "board" }, on: { computer: HERE } }],
    [{ kind: "settings", target: { quark: "board" }, on: { computer: STUDIO } }],
  ]);
});

/** The Mac's own window with the Studio reached and Matter's conversation opened. */
async function askedOnHere(macSaid: readonly string[] = []) {
  const mac = computer(HERE, "mac", board("board-mac"), macSaid);
  const studio = computer(STUDIO, "studio", board("board-studio"));
  saveArea(started([quarkWindow("board", 1, STUDIO)]));
  await act(async () =>
    root.render(
      <MatterApp
        bridge={mac.matter}
        agentBridge={mac.agent}
        elsewhere={[reached(studio)]}
        loadQuark={async () => boardUi}
      />,
    ),
  );
  await act(async () => {});
  const mark = container.querySelector<HTMLElement>(
    'button[aria-haspopup="menu"][aria-label^="Matter"]',
  );
  await act(async () => mark?.click());
  await act(async () => buttonIn(document, "Ask Matter")?.click());
  await act(async () => {});
  return windows().find((each) => each.querySelector(".conversation-window"));
}

/** Chooses `name` in the menu Matter's conversation's computer name opens. */
async function choose(conversation: HTMLElement | undefined, name: string) {
  const choice = conversation?.querySelector<HTMLElement>('button[aria-label^="Computer: "]');
  await act(async () => choice?.click());
  const row = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((each) =>
    each.textContent?.startsWith(name),
  );
  await act(async () => row?.click());
  await act(async () => {});
}

test("a started conversation's name is a menu too: it shows the other computer's conversation, and back", async () => {
  const conversation = await askedOnHere(["Hello"]);
  await choose(conversation, "studio");
  expect(conversation?.querySelector('button[aria-label="Computer: studio"]')).not.toBeNull();
  await choose(conversation, "mac");
  expect(conversation?.querySelector('button[aria-label="Computer: mac"]')).not.toBeNull();
});

test("what a computer's Matter conversation holds in its box stays in it as another computer's is shown", async () => {
  intoDraft(STUDIO, MATTER, "Tidy the inbox");
  const conversation = await askedOnHere();
  await choose(conversation, "studio");
  expect(conversation?.querySelector('button[aria-label="Computer: studio"]')).not.toBeNull();
  await choose(conversation, "mac");
  expect(conversation?.querySelector('button[aria-label="Computer: mac"]')).not.toBeNull();
  expect(keptDraft(HERE, MATTER).text).toBe("");
  expect(keptDraft(STUDIO, MATTER).text).toBe("Tidy the inbox");
});
