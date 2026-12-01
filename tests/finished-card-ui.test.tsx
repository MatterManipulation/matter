// @vitest-environment jsdom
import { AgentConversation } from "@matter/ui";
import * as Schema from "effect/Schema";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { navigated, started } from "../src/renderer/window-area.ts";
import type { MatterState, QuarkDescriptor, QuarkUiModule } from "../src/sdk/contracts.ts";
import type { FinishedCard, ShownConversation } from "../src/sdk/desktop.ts";
import { defineUi, type PlaceProps } from "../src/sdk/ui.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";
import { useNavigate } from "../src/sdk/window/everywhere.tsx";
import { finishedFrom } from "../src/server/finished-from.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { layoutStubs } from "./message-box-fixture.ts";
import { quarkWindow } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

/** Notes keeps one conversation per agent, at a place that names it. */
const views = defineViews({
  chat: {
    title: "Chat",
    params: Schema.Struct({
      agent: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
    }),
  },
});
/** At its start, Notes talks to A. */
function Chat({ params }: PlaceProps<typeof views, "chat">) {
  const navigate = useNavigate<typeof views>();
  const agent = params.agent ?? "a";
  return (
    <div>
      <output>{`with ${agent}`}</output>
      <button type="button" onClick={() => navigate("chat", { agent: "a" })}>
        Talk to A
      </button>
      <AgentConversation agent={{ key: agent, name: agent.toUpperCase() }} onOpenLink={() => {}} />
    </div>
  );
}
const notesUi: QuarkUiModule = { default: defineUi({ views, components: { chat: Chat } }) };

const notes = (installation: string): QuarkDescriptor => ({
  manifest: {
    id: "notes",
    title: "Notes",
    version: "1.0.0",
    kit: "2026.11.30.05",
    backend: { entry: "matter/backend.mjs" },
    renderer: "ui.js",
    window: { width: 600, height: 400 },
    icon: "icon.svg",
    views: viewsManifest(views),
    description: "Notes for tests.",
    operations: [],
  },
  installation,
  revision: "r1",
  enabled: true,
  status: "ready",
  run: 1,
  source: { kind: "folder", path: "/quarks/notes" },
  rendererUrl: "app://matter/quarks/notes/ui.js",
});

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  layoutStubs();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

/** Matter with Notes installed as `notes-1`, its window left open at B's
 * conversation, notifications on as by default, and main's finished turns
 * and clicked notices sent by the test. */
async function open() {
  saveArea(
    navigated(started([quarkWindow("notes")]), "quark:notes", {
      view: "chat",
      params: { agent: "b" },
    }),
  );
  const heard: {
    finished?: (turn: FinishedCard) => void;
    notice?: (conversation: ShownConversation) => void;
    state?: (state: MatterState) => void;
  } = {};
  const permissions = { installations: {}, seeWindows: true };
  const bridge = desktopBridge({
    platform: "darwin",
    state: async () => ({ quarks: [notes("notes-1")], permissions, hostStatus: "ready" }),
    subscribe: (listener) => {
      heard.state = listener;
      return () => {};
    },
    viewPreferences: {
      snapshot: { ok: true, preferences: {} },
      save: async () => {},
      restoreDefaults: async () => ({ ok: true, preferences: {} }),
    },
    onFinished: (listener) => {
      heard.finished = listener;
      return () => {};
    },
    onShowConversation: (listener) => {
      heard.notice = listener;
      return () => {};
    },
  });
  await act(async () => root.render(<MatterApp bridge={bridge} loadQuark={async () => notesUi} />));
  await act(async () => {});
  return heard;
}

const conversationOf = (key: string, installation = "notes-1") =>
  ({ kind: "quark", installation, key }) as const;
const turnOf = (key: string, installation = "notes-1", place?: string): FinishedCard => ({
  id: `turn-${key}-${installation}`,
  from: finishedFrom(
    { ...conversationOf(key, installation), record: "current" },
    [
      {
        owner: { ...conversationOf(key, installation), record: "old" },
        quark: { id: "notes", title: "Notes" },
        name: "Old agent",
        place: "Old conversation",
        engine: "opencode",
      },
      {
        owner: { ...conversationOf(key, installation), record: "current" },
        quark: { id: "notes", title: "Notes" },
        name: key.toUpperCase(),
        ...(place ? { place } : {}),
        engine: "opencode",
      },
    ],
    [notes(installation)],
  ),
  line: `${key.toUpperCase()} is done.`,
  conversation: conversationOf(key, installation),
});
const shown = () => container.querySelector("output")?.textContent;
const card = () => document.querySelector('[role="status"][aria-label^="Notes"]');
const buttonIn = (scope: ParentNode | null | undefined, text: string) =>
  [...(scope?.querySelectorAll("button") ?? [])].find((each) => each.textContent === text);
const click = (element: HTMLElement | undefined | null) =>
  act(async () => {
    if (!element) throw new Error("Nothing to click");
    element.click();
  });

/** Notes' window moved on from B's conversation to A's: A is in front, B was drawn last at its own place. */
async function talkingToA() {
  expect(shown()).toBe("with b");
  await click(buttonIn(container, "Talk to A"));
  expect(shown()).toBe("with a");
}

test("a turn that ends in another conversation of the quark in front shows its card, and Open goes to that conversation", async () => {
  const heard = await open();
  await talkingToA();

  // A's own turn, in front, shows no card.
  await act(async () => heard.finished?.(turnOf("a")));
  expect(card()).toBeNull();
  // B's, of the same quark, does, and its Open shows B.
  await act(async () => heard.finished?.(turnOf("b")));
  expect(card()?.textContent).toContain("B is done.");
  await click(buttonIn(card(), "Open"));
  expect(card()).toBeNull();
  expect(shown()).toBe("with b");
});

test("a clicked notice of another conversation's turn shows that conversation", async () => {
  const heard = await open();
  await talkingToA();
  await act(async () => heard.notice?.(conversationOf("b")));
  expect(shown()).toBe("with b");
});

test("a finished card names the agent's place before its answer, or the quark alone without one", async () => {
  const heard = await open();
  await talkingToA();
  await act(async () =>
    heard.finished?.(turnOf("b", "notes-1", "Apartment › Write a packing checklist")),
  );
  expect(card()?.getAttribute("aria-label")).toBe(
    "Notes · Apartment › Write a packing checklist: B is done.",
  );
  expect(card()?.textContent).toContain("Notes · Apartment › Write a packing checklist");
  expect(card()?.textContent).toContain("B is done.");
  expect(card()?.textContent).not.toContain("Old conversation");
  await act(async () => heard.finished?.(turnOf("c")));
  expect(card()?.getAttribute("aria-label")).toBe("Notes: C is done.");
  expect(card()?.textContent).toContain("C is done.");
  expect(card()?.textContent).not.toContain("Old conversation");
});

test("a card left from a quark installed again under its ID opens nothing of the new one, and says why", async () => {
  const heard = await open();
  await talkingToA();
  await act(async () => heard.finished?.(turnOf("b")));
  expect(card()).not.toBeNull();
  // Notes is removed and installed again: another installation, with its own conversations.
  await act(async () =>
    heard.state?.({
      quarks: [notes("notes-2")],
      permissions: { installations: {}, seeWindows: true },
      hostStatus: "ready",
    }),
  );
  await click(buttonIn(card(), "Open"));
  expect(document.body.textContent).toContain("That conversation's quark was removed.");
  expect(shown()).toBe("with a");
});
