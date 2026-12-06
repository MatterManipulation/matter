// @vitest-environment jsdom
// The waiting card with two computers held: each card reads and acts on its
// own computer, whichever is in front.
import * as Schema from "effect/Schema";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentBridge, QuarkAgentWaiting } from "../src/agent/bridge.ts";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import type { Connection } from "../src/renderer/connections.ts";
import { didntAnswer } from "../src/renderer/reach.ts";
import { started } from "../src/renderer/window-area.ts";
import type { AgentPersonAct } from "../src/sdk/agent-controls.ts";
import type { ConfirmationRequest, ConfirmationResolution } from "../src/sdk/confirmations.ts";
import type { MatterState, QuarkDescriptor, QuarkUiModule } from "../src/sdk/contracts.ts";
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { MATTER_SERVER } from "../src/sdk/matter-names.ts";
import { defineUi } from "../src/sdk/ui.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { agentBridge, desktopBridge } from "./bridge-fixture.ts";
import { layoutStubs } from "./message-box-fixture.ts";
import { HERE, quarkWindow } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

const STUDIO = "00000000-0000-4000-8000-0000000000aa";

const views = defineViews({ board: { title: "Board", params: Schema.Struct({}) } });
const boardUi: QuarkUiModule = {
  default: defineUi({
    views,
    components: {
      board: () => <p>The board</p>,
    },
  }),
};
/** Board, whose agents' "tidy" needs its allowed action "Tidy the board". */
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
    permissions: [{ id: "tidy", title: "Tidy the board" }],
    operations: [
      {
        name: "tidy",
        member: "tidy",
        title: "Tidy",
        description: "Tidies the board",
        service: "board.agent",
        effect: "write",
        permission: "tidy",
        inputSchema: { type: "object" },
      },
    ],
  },
  installation,
  revision: "r1",
  enabled: true,
  status: "ready",
  run: 1,
  source: { kind: "folder", path: "/quarks/board" },
  rendererUrl: "/quarks/board/ui.js?revision=r1",
});

/** A computer's Matter with Board, every allowed action off: what is asked
 * of it, and ways to tell the page what it holds. */
function computer(id: string, name: string) {
  const answers: ConfirmationResolution[] = [];
  const acts: { owner: ConversationAddress; act: AgentPersonAct }[] = [];
  const permissions: [string, string, boolean][] = [];
  const confirmations = new Set<(requests: ConfirmationRequest[]) => void>();
  const agents = new Set<(waiting: QuarkAgentWaiting[]) => void>();
  const state: MatterState = {
    quarks: [board(`board-${name}`)],
    permissions: { installations: {}, seeWindows: true },
    hostStatus: "ready",
  };
  const matter: DesktopBridge = desktopBridge({
    computer: { id, name, icon: "desktop" },
    state: async () => state,
    setPermission: async (installation, _revision, action, on) => {
      permissions.push([installation, action, on]);
    },
    confirmations: {
      snapshot: async () => [],
      subscribe(next) {
        confirmations.add(next);
        return () => confirmations.delete(next);
      },
      resolve: async (answer) => {
        answers.push(answer);
        return { ok: true };
      },
    },
  });
  const agent: AgentBridge = agentBridge({
    act: async (owner, done) => {
      acts.push({ owner, act: done });
      return { ok: true };
    },
    quarkAgents: {
      snapshot: async () => [],
      subscribe(next) {
        agents.add(next);
        return () => agents.delete(next);
      },
    },
  });
  const tell =
    <T,>(listeners: Set<(value: T) => void>) =>
    (value: T) =>
      act(async () => {
        for (const listener of listeners) listener(value);
      });
  return {
    matter,
    agent,
    answers,
    acts,
    permissions,
    ask: tell(confirmations),
    agentsAsk: tell(agents),
  };
}
type Computer = ReturnType<typeof computer>;

const reached = (there: Computer): Connection => ({
  computer: there.matter.computer,
  matter: there.matter,
  agent: there.agent,
  base: `/computers/${there.matter.computer.id}`,
  state: { kind: "live" },
});

/** What Board's builder on `installation` asks: to tidy, which its action allows. */
const tidying = (installation: string, askedAt = 1): QuarkAgentWaiting => ({
  owner: { kind: "quark", installation, key: "builder", record: "life-1" },
  quark: { id: "board", title: "Board" },
  name: "Builder",
  approvals: [
    {
      id: "tidy-1",
      askedAt,
      title: "tidy",
      mcp: { server: MATTER_SERVER, tool: "tidy" },
      options: [
        { id: "yes", name: "Allow", kind: "allow_once" },
        { id: "no", name: "Decline", kind: "reject_once" },
      ],
    },
  ],
  questions: [],
});

const deploy = (askedAt: number, id = "deploy"): ConfirmationRequest => ({
  id,
  title: `Deploy ${id}?`,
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
  layoutStubs();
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

/** The Mac's own window with the Studio reached. */
async function both(mac: Computer, studio: Computer) {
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
}

test("an approval is its own computer's, and allowing it turns no allowed action on: Matter's own card does that", async () => {
  const mac = computer(HERE, "mac");
  const studio = computer(STUDIO, "studio");
  // The Studio's Board in sight, whose builder's ask shows in full under the mark.
  saveArea(started([quarkWindow("board", 1, STUDIO)]));
  await both(mac, studio);
  await studio.agentsAsk([tidying("board-studio")]);
  expect(card()?.textContent).not.toContain("is off");
  expect(buttonIn(card(), "Turn on and allow")).toBeNull();
  await armed();
  await act(async () => buttonIn(card(), "Allow")?.click());
  await act(async () => {});
  expect(studio.permissions).toEqual([]);
  expect(mac.permissions).toEqual([]);
  expect(studio.acts.map(({ act }) => act)).toEqual([
    { op: "answer", approval: "tidy-1", option: "yes" },
  ]);
  expect(mac.acts).toEqual([]);
});

test("a card from another computer never takes the one in front from under the person, though older by its own clock", async () => {
  const mac = computer(HERE, "mac");
  const studio = computer(STUDIO, "studio");
  await both(mac, studio);
  await mac.ask([deploy(10, "site")]);
  expect(card()?.querySelector(".waiting-title")?.textContent).toBe("Deploy site?");
  // The Studio comes back with an ask its clock says is older.
  await studio.ask([deploy(1, "docs")]);
  expect(card()?.querySelector(".waiting-title")?.textContent).toBe("Deploy site?");
  expect(card()?.querySelector('[role="status"]')?.textContent).toBe("2 of 2");
  // Answered, the card goes on to what waits.
  await armed();
  await act(async () => buttonIn(card(), "Deploy")?.click());
  await mac.ask([]);
  expect(card()?.querySelector(".waiting-title")?.textContent).toBe("Deploy docs?");
});

test("a request from each computer shows once on the card, names its computer, and its answer reaches only that computer, the other's window in front", async () => {
  const mac = computer(HERE, "mac");
  const studio = computer(STUDIO, "studio");
  // The Studio's Board is the window in front.
  saveArea(started([quarkWindow("board", 1, STUDIO)]));
  await both(mac, studio);
  // Both computers hold a request of the same ID.
  await mac.ask([deploy(1)]);
  await studio.ask([deploy(2)]);
  expect(card()?.querySelector('[role="status"]')?.textContent).toBe("1 of 2");
  expect(card()?.querySelector(".waiting-who")?.textContent).toContain("·\u00a0mac");
  await armed();
  await act(async () => buttonIn(card(), "Deploy")?.click());
  expect(mac.answers).toEqual([{ id: "deploy", decision: "confirmed" }]);
  expect(studio.answers).toEqual([]);
  await mac.ask([]);
  expect(card()?.querySelector('[role="status"]')).toBeNull();
  expect(card()?.querySelector(".waiting-who")?.textContent).toContain("·\u00a0studio");
  await armed();
  await act(async () => buttonIn(card(), "Deploy")?.click());
  expect(studio.answers).toEqual([{ id: "deploy", decision: "confirmed" }]);
  expect(mac.answers).toHaveLength(1);
});

test("a confirmation answer lost on a dropped connection waits for a fresh press on reconnect before resending", async () => {
  const mac = computer(HERE, "mac");
  const studio = computer(STUDIO, "studio");
  const arrived: string[] = [];
  const going = new Set<(cause: unknown) => void>();
  let back = false;
  const connection: Connection = {
    ...reached(studio),
    matter: {
      ...studio.matter,
      confirmations: {
        ...studio.matter.confirmations,
        resolve: (answer) => {
          if (back) return studio.matter.confirmations.resolve(answer);
          arrived.push(answer.id);
          return new Promise<never>((_, fail) => void going.add(fail));
        },
      },
    },
  };
  await act(async () =>
    root.render(
      <MatterApp
        bridge={mac.matter}
        agentBridge={mac.agent}
        elsewhere={[connection]}
        loadQuark={async () => boardUi}
      />,
    ),
  );
  await act(async () => {});
  const request = deploy(1);
  await studio.ask([request]);
  await armed();
  await act(async () => buttonIn(card(), "Deploy")?.click());
  expect(arrived).toEqual(["deploy"]);
  // Connection drops with the answer in flight, then the card returns after reconnect.
  await act(async () => {
    back = true;
    for (const fail of going) fail(didntAnswer(studio.matter.computer));
  });
  expect(card()?.textContent).toContain("May not have reached studio.");
  await studio.ask([]);
  expect(card()).toBeNull();
  await studio.ask([request]);
  expect(card()?.textContent).toContain("You sent Deploy. May not have reached studio.");
  expect(studio.answers).toEqual([]);
  await armed();
  await act(async () => buttonIn(card(), "Deploy")?.click());
  expect(studio.answers).toEqual([{ id: "deploy", decision: "confirmed" }]);
});
