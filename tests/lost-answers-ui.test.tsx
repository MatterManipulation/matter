// @vitest-environment jsdom
// An answer the person sends from the waiting card to another computer that
// goes away with it on its way, failing as a closed socket's request fails
// (`didntAnswer`, as `lost-answers-door.test.ts` sees one fail over a real
// door): it says so on the card, and once that computer is back, while the
// request still waits there, with what was sent; it goes again only at the
// person's press. The page never sends it again.
import * as Schema from "effect/Schema";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentBridge, QuarkAgentWaiting } from "../src/agent/bridge.ts";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import type { Connection } from "../src/renderer/connections.ts";
import { didntAnswer } from "../src/renderer/reach.ts";
import { started } from "../src/renderer/window-area.ts";
import type { AgentPersonAct } from "../src/sdk/agent-controls.ts";
import type { ConfirmationRequest, ConfirmationResolution } from "../src/sdk/confirmations.ts";
import type { MatterState, QuarkDescriptor, QuarkUiModule } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { defineUi } from "../src/sdk/ui.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { PendingPanel } from "../src/ui/conversation/RequestCards.tsx";
import { agentBridge, conversationHost, desktopBridge } from "./bridge-fixture.ts";
import { HERE, quarkWindow } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

const STUDIO = { id: "00000000-0000-4000-8000-0000000000aa", name: "studio" };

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

/** A computer's Matter: what waits there, which it says to each page that
 * reads it, and the answers that reach it. */
function computer(id: string, name: string) {
  const answers: ConfirmationResolution[] = [];
  const acts: AgentPersonAct[] = [];
  let requests: ConfirmationRequest[] = [];
  let agents: QuarkAgentWaiting[] = [];
  const toRequests = new Set<(requests: ConfirmationRequest[]) => void>();
  const toAgents = new Set<(waiting: QuarkAgentWaiting[]) => void>();
  const state: MatterState = {
    quarks: [board(`board-${name}`)],
    permissions: { installations: {}, seeWindows: true },
    hostStatus: "ready",
  };
  const matter: DesktopBridge = desktopBridge({
    computer: { id, name, icon: "desktop" },
    state: async () => state,
    confirmations: {
      snapshot: async () => requests,
      subscribe(next) {
        toRequests.add(next);
        return () => toRequests.delete(next);
      },
      resolve: async (answer) => {
        answers.push(answer);
        return { ok: true };
      },
    },
  });
  const agent: AgentBridge = agentBridge({
    act: async (_owner, done) => {
      acts.push(done);
      return { ok: true };
    },
    quarkAgents: {
      snapshot: async () => agents,
      subscribe(next) {
        toAgents.add(next);
        return () => toAgents.delete(next);
      },
    },
  });
  return {
    matter,
    agent,
    answers,
    acts,
    holds: (next: ConfirmationRequest[]) =>
      act(async () => {
        requests = next;
        for (const listener of toRequests) listener(next);
      }),
    agentsAsk: (next: QuarkAgentWaiting[]) =>
      act(async () => {
        agents = next;
        for (const listener of toAgents) listener(next);
      }),
  };
}
type Computer = ReturnType<typeof computer>;

const held = (there: Computer): Connection => ({
  computer: there.matter.computer,
  matter: there.matter,
  agent: there.agent,
  base: `/computers/${there.matter.computer.id}`,
  state: { kind: "live" },
});

/**
 * The Studio as the page holds it while its answers are on their way: each
 * answer arrives there (`arrived`) and isn't replied to, until `close` ends
 * its connection with them on their way, which fails each as a closed
 * socket's request does. Back, it answers as `there` does.
 */
function overTheWay(there: Computer) {
  const arrived: string[] = [];
  const going = new Set<(cause: unknown) => void>();
  let back = false;
  const onItsWay = <T,>(what: string, answered: () => Promise<T>): Promise<T> => {
    if (back) return answered();
    arrived.push(what);
    return new Promise<never>((_, failed) => void going.add(failed));
  };
  const connection: Connection = {
    ...held(there),
    matter: {
      ...there.matter,
      confirmations: {
        ...there.matter.confirmations,
        resolve: (answer) => onItsWay("resolve", () => there.matter.confirmations.resolve(answer)),
      },
    },
    agent: {
      ...there.agent,
      act: (owner, done) => onItsWay("act", () => there.agent.act(owner, done)),
    },
  };
  return {
    arrived,
    connection,
    close: () =>
      act(async () => {
        back = true;
        for (const fail of going) fail(didntAnswer(there.matter.computer));
      }),
  };
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  forgetConversations();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const card = () =>
  document.querySelector<HTMLElement>('[role="dialog"][aria-label="Waiting for you"]');
const buttonIn = (scope: ParentNode | null | undefined, label: string) =>
  [...(scope?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (button) => button.getAttribute("aria-label") === label || button.textContent === label,
  ) ?? null;
const buttonStarting = (scope: ParentNode | null | undefined, label: string) =>
  [...(scope?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((button) =>
    button.textContent?.startsWith(label),
  ) ?? null;
/** As long as a card waits before it takes a press, or a pressed option before it goes. */
const armed = () => act(() => new Promise((resolve) => setTimeout(resolve, 700)));

/** The Mac's own window holding the Studio as `studio` says, or not at all. */
const draw = (mac: Computer, studio: Connection | undefined) =>
  act(async () =>
    root.render(
      <MatterApp
        bridge={mac.matter}
        agentBridge={mac.agent}
        elsewhere={studio ? [studio] : []}
        loadQuark={async () => boardUi}
      />,
    ),
  );

/**
 * Sends the card's answer by `press` to the Studio, whose connection ends
 * with it on its way, failing it; the card the answer was sent from goes
 * (`gone`, what the Studio asked leaving the page), and comes back drawn
 * anew as the Studio tells again what still waits there (`ask`).
 */
async function lostOnTheWay(
  ask: (studio: Computer) => Promise<void>,
  gone: (studio: Computer) => Promise<void>,
  press: () => Promise<void>,
) {
  const mac = computer(HERE, "mac");
  const studio = computer(STUDIO.id, "studio");
  const door = overTheWay(studio);
  await draw(mac, door.connection);
  await act(async () => {});
  await ask(studio);
  await armed();
  await press();
  expect(door.arrived).toHaveLength(1);
  await door.close();
  expect(card()?.textContent).toContain("May not have reached studio.");
  // The card goes, and what it sent with it; what the Studio asked still waits there.
  await gone(studio);
  expect(card()).toBeNull();
  await ask(studio);
  return { mac, studio, door };
}

test("a confirmation's answer lost on the way says so once its computer is back, and goes again only at the person's press", async () => {
  const deploy: ConfirmationRequest = {
    id: "deploy",
    title: "Deploy the site?",
    rows: [],
    confirmLabel: "Deploy",
    requester: { id: "board", installation: "board-studio", title: "Board" },
    askedAt: 1,
  };
  const { studio, door } = await lostOnTheWay(
    (there) => there.holds([deploy]),
    (there) => there.holds([]),
    () => act(async () => buttonIn(card(), "Deploy")?.click()),
  );
  expect(card()?.textContent).toContain("You sent Deploy. May not have reached studio.");
  expect(door.arrived).toEqual(["resolve"]);
  expect(studio.answers).toEqual([]);
  await armed();
  await act(async () => buttonIn(card(), "Deploy")?.click());
  expect(studio.answers).toEqual([{ id: "deploy", decision: "confirmed" }]);
  await studio.holds([]);
  expect(card()).toBeNull();
});

/** Board's builder on the Studio, asking what `asks` says, its window in sight. */
const builder = (asks: Partial<QuarkAgentWaiting>): QuarkAgentWaiting => ({
  owner: { kind: "quark", installation: "board-studio", key: "builder", record: "life-1" },
  quark: { id: "board", title: "Board" },
  name: "Builder",
  approvals: [],
  questions: [],
  ...asks,
});

test("an approval's answer lost on the way says so with what was chosen, and goes again only at the person's press", async () => {
  saveArea(started([quarkWindow("board", 1, STUDIO.id)]));
  const approval = {
    id: "run",
    askedAt: 1,
    title: "make build",
    toolKind: "execute" as const,
    input: "make build",
    options: [
      { id: "yes", name: "Allow", kind: "allow_once" as const },
      { id: "no", name: "Decline", kind: "reject_once" as const },
    ],
  };
  const { studio, door } = await lostOnTheWay(
    (there) => there.agentsAsk([builder({ approvals: [approval] })]),
    (there) => there.agentsAsk([]),
    () => act(async () => buttonIn(card(), "Allow")?.click()),
  );
  expect(card()?.textContent).toContain("You sent Allow. May not have reached studio.");
  expect(door.arrived).toEqual(["act"]);
  expect(studio.acts).toEqual([]);
  await armed();
  await act(async () => buttonIn(card(), "Allow")?.click());
  expect(studio.acts).toEqual([{ op: "answer", approval: "run", option: "yes" }]);
});

test("a question's answer lost on the way says so with what was chosen, and goes again only at the person's press", async () => {
  saveArea(started([quarkWindow("board", 1, STUDIO.id)]));
  const question = {
    id: "store",
    askedAt: 1,
    kind: "form" as const,
    message: "Where should it keep its cards?",
    fields: [
      {
        key: "store",
        title: "Storage",
        required: true,
        kind: "choice" as const,
        options: [
          { value: "file", title: "A file" },
          { value: "pg", title: "Postgres" },
        ],
      },
    ],
  };
  const { studio, door } = await lostOnTheWay(
    (there) => there.agentsAsk([builder({ questions: [question] })]),
    (there) => there.agentsAsk([]),
    async () => {
      await act(async () => buttonStarting(card(), "Postgres")?.click());
      await armed();
    },
  );
  expect(card()?.textContent).toContain("You sent Postgres. May not have reached studio.");
  expect(door.arrived).toEqual(["act"]);
  expect(studio.acts).toEqual([]);
  await armed();
  await act(async () => buttonStarting(card(), "Postgres")?.click());
  await armed();
  expect(studio.acts).toEqual([
    {
      op: "reply",
      question: "store",
      reply: { action: "accept", content: { store: "pg" } },
    },
  ]);
});

test("the conversation's panel keeps an answer lost on the way as the card does: drawn again, it says so", async () => {
  const studio = computer(STUDIO.id, "studio");
  const door = overTheWay(studio);
  const host = conversationHost({
    connection: {
      computer: STUDIO.id,
      name: "studio",
      agent: door.connection.agent,
      confirmations: undefined,
      base: "",
    },
  });
  const ask = builder({}).owner;
  const approval = {
    id: "run",
    askedAt: 1,
    title: "make build",
    toolKind: "execute" as const,
    input: "make build",
    options: [{ id: "yes", name: "Allow", kind: "allow_once" as const }],
  };
  const panel = () => (
    <ConversationHostContext.Provider value={host}>
      <PendingPanel
        onOpenLink={() => {}}
        calls={new Map()}
        asks={[{ request: { owner: ask, kind: "approval", approval } }]}
      />
    </ConversationHostContext.Provider>
  );
  await act(async () => root.render(panel()));
  await armed();
  await act(async () => buttonIn(container, "Allow")?.click());
  await door.close();
  expect(container.textContent).toContain("You sent Allow. May not have reached studio.");
  // The window closes and opens again: the panel is drawn anew.
  await act(async () => root.render(null));
  await act(async () => root.render(panel()));
  expect(container.textContent).toContain("You sent Allow. May not have reached studio.");
  expect(door.arrived).toEqual(["act"]);
  expect(studio.acts).toEqual([]);
});
