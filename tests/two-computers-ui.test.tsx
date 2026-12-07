// @vitest-environment jsdom

import { AgentConversation } from "@matter/ui";
import { GluonHostContext, QuarkScopeContext, QuarkWindowContext } from "@matter/ui/host";
import * as Schema from "effect/Schema";
import { act, useContext, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { ComputersView } from "../src/contract/computers.ts";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import type { Connection } from "../src/renderer/connections.ts";
import { didntAnswer } from "../src/renderer/reach.ts";
import { navigated, started } from "../src/renderer/window-area.ts";
import type {
  AgentControlResult,
  ConversationAsks,
  ConversationNews,
  ConversationRead,
} from "../src/sdk/agent-controls.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import type { AgentState } from "../src/sdk/agent-state.ts";
import type { MatterState, QuarkDescriptor, QuarkUiModule } from "../src/sdk/contracts.ts";
import type { ConversationTarget } from "../src/sdk/conversations.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { fileUrl } from "../src/sdk/disk.ts";
import type { GluonAddress } from "../src/sdk/gluons.ts";
import { defineUi, type PlaceProps } from "../src/sdk/ui.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";
import { agentBridge, desktopBridge, noConversation } from "./bridge-fixture.ts";
import { layoutStubs, messageBox, writeIn } from "./message-box-fixture.ts";
import { HERE, quarkWindow } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

const STUDIO = "00000000-0000-4000-8000-0000000000aa";
const views = defineViews({
  thread: { title: "Thread", params: Schema.Struct({ id: Schema.optionalKey(Schema.String) }) },
});

/** A thread view: it sends to its thread and shows a file of it, as Code's
 * does, and holds one of its own quark's gluons, as a thread holds its terminal. */
function ThreadView({ params, client }: PlaceProps<typeof views, "thread">) {
  const port = useContext(QuarkWindowContext);
  const gluons = useContext(GluonHostContext);
  const scope = useContext(QuarkScopeContext);
  const [held, setHeld] = useState("none");
  useEffect(() => {
    if (!gluons || !scope) return;
    const ref = {
      quark: { id: scope.id, installation: scope.installation, title: "Code" },
      kind: "terminal",
      id: `term-${params.id}`,
      title: "Terminal",
    };
    return gluons.watch(ref, (showing) => setHeld(showing.state));
  }, [gluons, scope, params.id]);
  const send = () =>
    void port?.call("threads", "send", { thread: params.id }, new AbortController().signal);
  return (
    <div>
      <button type="button" onClick={send}>
        Send in {params.id}
      </button>
      <img alt={`What ${params.id} made`} src={client.fileUrl(`/work/${params.id}.png`)} />
      <output aria-label="Held terminal">{held}</output>
    </div>
  );
}
const threadUi: QuarkUiModule = {
  default: defineUi({ views, components: { thread: ThreadView } }),
};

/** Code as a computer's Matter describes it: the same ID on every computer, its own installation. */
const code = (installation: string, revision: string): QuarkDescriptor => ({
  manifest: {
    id: "code",
    title: "Code",
    version: "1.0.0",
    kit: "2026.11.30.05",
    backend: { entry: "matter/backend.mjs" },
    renderer: "ui.js",
    window: { width: 600, height: 400 },
    icon: "icon.svg",
    views: viewsManifest(views),
    description: "Code for tests.",
    operations: [],
  },
  installation,
  revision,
  enabled: true,
  status: "ready",
  run: 1,
  source: { kind: "folder", path: "/quarks/code" },
  rendererUrl: `/quarks/code/ui.js?revision=${revision}`,
});

/** A computer's Matter with Code, recording the calls its bridge is asked. */
function computer(quark: QuarkDescriptor, overrides: Partial<DesktopBridge> = {}) {
  const calls: unknown[] = [];
  const watched: GluonAddress[][] = [];
  const state: MatterState = {
    quarks: [quark],
    permissions: { installations: {}, seeWindows: true },
    hostStatus: "ready",
  };
  const bridge = desktopBridge({
    state: async () => state,
    call: async (_quark, call) => {
      calls.push(call.input);
      return { ok: true, value: null };
    },
    gluons: {
      ...desktopBridge().gluons,
      watch: async (gluons) => void watched.push(gluons),
    },
    ...overrides,
  });
  return { bridge, calls, watched };
}

/** Another computer with Code, as the page holds its connection: its files
 * and its package under its computer's segment. */
function studioComputer(
  quark: QuarkDescriptor = code("code-studio", "r2"),
  overrides: Partial<DesktopBridge> = {},
) {
  const studio = computer(quark, {
    ...overrides,
    computer: { id: STUDIO, name: "studio", icon: "desktop" },
    served: {
      files: `app://files/computers/${STUDIO}`,
      apps: `app://mcp-apps/computers/${STUDIO}`,
    },
  });
  const elsewhere: Connection = {
    computer: studio.bridge.computer,
    matter: studio.bridge,
    agent: undefined,
    base: `/computers/${STUDIO}`,
    state: { kind: "live" },
  };
  return { studio, elsewhere };
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const windows = () => [...container.querySelectorAll<HTMLElement>('[role="dialog"]')];
const inWindow = (window: HTMLElement | undefined, label: string) =>
  [...(window?.querySelectorAll("button") ?? [])].find((each) => each.textContent === label);

test("two computers' Code, at the same thread of the same view, each load, call and show files on their own computer", async () => {
  const here = computer(code("code-here", "r1"));
  const { studio, elsewhere } = studioComputer();
  const thread = { view: "thread", params: { id: "t1" } };
  const area = started([quarkWindow("code", 1, HERE), quarkWindow("code", 2, STUDIO)]);
  saveArea(navigated(navigated(area, "quark:code", thread), "quark:code#2", thread));
  const loaded: string[] = [];
  await act(async () =>
    root.render(
      <MatterApp
        bridge={here.bridge}
        elsewhere={[elsewhere]}
        loadQuark={async (url) => {
          loaded.push(url);
          return threadUi;
        }}
      />,
    ),
  );
  await act(async () => {});

  // Each computer's package loads from its own computer's addresses.
  expect(loaded.sort()).toEqual([
    `/computers/${STUDIO}/quarks/code/ui.js?revision=r2`,
    "/quarks/code/ui.js?revision=r1",
  ]);
  const [first, second] = windows();
  expect(windows()).toHaveLength(2);
  // Each window's files are its computer's.
  const picture = (window: HTMLElement | undefined) =>
    window?.querySelector("img")?.getAttribute("src");
  expect(picture(first)).toBe(fileUrl(here.bridge.served.files, "/work/t1.png"));
  expect(picture(second)).toBe(fileUrl(`app://files/computers/${STUDIO}`, "/work/t1.png"));
  // A gluon each window holds is watched on its own computer, and reads as its quark's there.
  const held = (window: HTMLElement | undefined) =>
    window?.querySelector('[aria-label="Held terminal"]')?.textContent;
  expect([held(first), held(second)]).toEqual(["opening", "opening"]);
  expect(here.watched.flat().map((each) => each.quark.installation)).toEqual(["code-here"]);
  expect(studio.watched.flat().map((each) => each.quark.installation)).toEqual(["code-studio"]);
  // A send in each window reaches its own computer, once, and never the other.
  await act(async () => inWindow(second, "Send in t1")?.click());
  expect(studio.calls).toEqual([{ thread: "t1" }]);
  expect(here.calls).toEqual([]);
  await act(async () => inWindow(first, "Send in t1")?.click());
  expect(here.calls).toEqual([{ thread: "t1" }]);
  expect(studio.calls).toHaveLength(1);
});

test("removing a computer here closes its windows with it, and keeps this computer's", async () => {
  const added = { id: STUDIO, name: "studio", origin: "https://studio.example.ts.net:4000" };
  const listeners = new Set<(view: ComputersView) => void>();
  const here = computer(code("code-here", "r1"), {
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [added] }),
      onChange: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      ticket: () => new Promise(() => {}),
    },
  });
  saveArea(started([quarkWindow("code", 1, HERE), quarkWindow("code", 2, STUDIO)]));
  await act(async () =>
    root.render(<MatterApp bridge={here.bridge} loadQuark={async () => threadUi} />),
  );
  await act(async () => {});
  expect(windows()).toHaveLength(2);
  expect(container.textContent).toContain("Connecting to studio");
  await act(async () => {
    for (const listener of listeners) listener({ ok: true, computers: [] });
  });
  expect(windows()).toHaveLength(1);
  expect(container.textContent).not.toContain("studio");
});

/** A computer's agents holding one Code thread at `key`, as its Matter
 * answers: what each was sent, and the answer to a send. */
function agentsWith(
  installation: string,
  key: string,
  send: () => Promise<AgentControlResult>,
  held: AgentEntry[] = [],
  asks: ConversationAsks = { approvals: [], questions: [] },
) {
  const sent: { id: string; text: string }[] = [];
  const listeners = new Set<(news: ConversationNews) => void>();
  const agent = agentBridge({
    conversation: {
      ...noConversation,
      snapshot: async (conversation) =>
        conversation.kind === "quark" && conversation.key === key
          ? {
              ok: true,
              address: { ...conversation, record: `${installation}-life` },
              snapshot: { seq: 0, state: READY, entries: held, feed: "f", last: 0, older: {} },
              asks,
            }
          : { ok: false, problem: { code: "AGENT_NOT_OPEN", message: "Not open" } },
      request: async (_to, request) => {
        if (request.op === "send") sent.push({ id: request.id, text: request.text });
        return request.op === "send" ? send() : { ok: true };
      },
      news: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  });
  /** That computer's journal holding the messages it was sent, as its news says. */
  const holds = () =>
    act(async () => {
      for (const listener of listeners)
        listener({
          type: "change",
          address: { kind: "quark", installation, key, record: `${installation}-life` },
          change: {
            seq: 1,
            feed: "f",
            entries: sent.map(({ id, text }) => ({
              kind: "message" as const,
              id,
              at: 1,
              from: { kind: "person" as const },
              text,
              delivery: { state: "accepted" as const },
            })),
          },
        });
    });
  return { agent, sent, holds };
}
const READY: AgentState = {
  engine: "claude",
  connection: "ready",
  running: false,
  settled: true,
  options: [],
  waiting: [],
};

/** A thread view that is its agent's conversation, as Code's is. */
const conversationUi: QuarkUiModule = {
  default: defineUi({
    views,
    components: {
      thread: ({ params }) => (
        <AgentConversation
          agent={{ key: params.id ?? "t1", name: "Thread" }}
          onOpenLink={() => {}}
        />
      ),
    },
  }),
};

test("a reply sent in the Studio's thread, taken there with its answer lost as the socket goes, goes again to the Studio under its ID and never to this computer, and the Studio's journal holds it once", async () => {
  layoutStubs();
  const hereAgents = agentsWith("code-here", "t1", async () => ({ ok: true }));
  // The Studio takes the message, and its socket goes before the answer comes
  // back; sent again, the Studio answers, as it does a message it already took.
  let tries = 0;
  const studioAgents = agentsWith("code-studio", "t1", async () => {
    tries += 1;
    if (tries === 1) throw didntAnswer({ id: STUDIO, name: "studio" });
    return { ok: true };
  });
  const here = computer(code("code-here", "r1"));
  const { elsewhere } = studioComputer();
  const thread = { view: "thread", params: { id: "t1" } };
  saveArea(
    navigated(
      navigated(
        started([quarkWindow("code", 1, HERE), quarkWindow("code", 2, STUDIO)]),
        "quark:code",
        thread,
      ),
      "quark:code#2",
      thread,
    ),
  );
  await act(async () =>
    root.render(
      <MatterApp
        bridge={here.bridge}
        agentBridge={hereAgents.agent}
        elsewhere={[{ ...elsewhere, agent: studioAgents.agent }]}
        loadQuark={async () => conversationUi}
      />,
    ),
  );
  await act(async () => {});
  const [, studios] = windows();
  const field = await messageBox(studios as HTMLElement, "Message Thread");
  await writeIn(field, "Ship it");
  await act(async () => studios?.querySelector<HTMLElement>('button[aria-label="Send"]')?.click());
  await act(async () => {});
  // Not back in the box: it went again, under the same ID, to the Studio alone.
  expect(field.value).toBe("");
  expect(studioAgents.sent.map(({ text }) => text)).toEqual(["Ship it", "Ship it"]);
  expect(new Set(studioAgents.sent.map(({ id }) => id)).size).toBe(1);
  expect(hereAgents.sent).toEqual([]);
  expect(studios?.querySelector('[role="alert"]')).toBeNull();
  // The Studio's journal holds it once.
  await studioAgents.holds();
  expect(studios?.textContent?.split("Ship it").length).toBe(2);
  expect(hereAgents.sent).toEqual([]);
});

const withController: QuarkUiModule = {
  default: defineUi({
    views,
    components: { thread: ThreadView },
    Controller: ({ client }) => <output>{client.fileUrl("/controller")}</output>,
  }),
};

test("a quark's Controller runs only for the page's own computer", async () => {
  const here = computer(code("code-here", "r1"));
  const { elsewhere } = studioComputer();
  await act(async () =>
    root.render(
      <MatterApp
        bridge={here.bridge}
        elsewhere={[elsewhere]}
        loadQuark={async () => withController}
      />,
    ),
  );
  await act(async () => {});
  const controllers = [...container.querySelectorAll(".matter-quark-controller output")];
  expect(controllers.map((each) => each.textContent)).toEqual([
    fileUrl(here.bridge.served.files, "/controller"),
  ]);
});

test("a browser page of a computer runs no Controller of its quarks: that is Matter's own window's", async () => {
  const here = computer(code("code-here", "r1"), { inApp: false });
  const { elsewhere } = studioComputer();
  await act(async () =>
    root.render(
      <MatterApp
        bridge={here.bridge}
        elsewhere={[elsewhere]}
        loadQuark={async () => withController}
      />,
    ),
  );
  await act(async () => {});
  expect(container.querySelector(".matter-workspace")).not.toBeNull();
  expect(container.querySelectorAll(".matter-quark-controller")).toHaveLength(0);
});

const FAR_TREE = "b".repeat(32);
const FAR_DEVICE = "0d9c3a4e-8f5b-4c1d-9a2e-6b7f8c9d0e1f";
/** The pieces of this computer's Code thread holding a helper's row on the
 * Studio, the Studio holding that helper's conversation as `snapshot` answers it. */
function farPieces(
  snapshot: (conversation: ConversationTarget) => Promise<ConversationRead>,
  studioState: Connection["state"] = { kind: "live" },
  hereAsks?: ConversationAsks,
) {
  layoutStubs();
  const row: AgentEntry = {
    kind: "tool",
    id: "row-1",
    at: Date.now() - 60_000,
    turn: "t",
    title: "Fix the build",
    status: "in_progress",
    subagent: {
      helper: { helper: FAR_TREE, on: { id: STUDIO, name: "studio", device: FAR_DEVICE } },
      description: "Fix the build",
      runs: { engine: "codex" },
      state: "running",
    },
  };
  const asked: AgentEntry = {
    kind: "message",
    id: "m-1",
    at: Date.now() - 61_000,
    from: { kind: "person" },
    text: "Fix the build on the Studio",
    delivery: { state: "accepted", turn: "t" },
  };
  const hereAgents = agentsWith(
    "code-here",
    "t1",
    async () => ({ ok: true }),
    [asked, row],
    hereAsks,
  );
  const read: unknown[] = [];
  const sent: { to: unknown; text: string }[] = [];

  const studioAgent = agentBridge({
    conversation: {
      ...noConversation,
      snapshot: async (conversation) => {
        read.push(conversation);
        return snapshot(conversation);
      },
      request: async (to, request) => {
        if (request.op === "send") sent.push({ to, text: request.text });
        return { ok: true };
      },
      news: () => () => {},
    },
  });
  // The Studio on this computer's roster, where a computer the page holds is.
  const added = { id: STUDIO, name: "studio", origin: "https://studio.example.ts.net:4000" };
  const here = computer(code("code-here", "r1"), {
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [added] }),
      ticket: () => new Promise(() => {}),
    },
  });
  const { elsewhere } = studioComputer();
  const area = navigated(started([quarkWindow("code", 1, HERE)]), "quark:code", {
    view: "thread",
    params: { id: "t1" },
  });
  const studio: Connection = { ...elsewhere, agent: studioAgent, state: studioState };
  return { hereAgents, read, sent, here, studio, area };
}

/** The far row of this computer's thread, pressed: the view it opens. */
async function openFar() {
  const [window] = windows();
  const open = window?.querySelector<HTMLElement>(
    'button[aria-label="Open Fix the build, on studio"]',
  );
  expect(open?.hasAttribute("disabled")).toBe(false);
  await act(async () => open?.click());
  await act(async () => {});
  return window?.querySelector<HTMLElement>('[aria-label="Helper: Fix the build"]');
}

/** This computer's Code thread holding a helper's row on the Studio, the
 * Studio holding that helper's conversation as `snapshot` answers it; the row pressed. */
async function farRow(
  snapshot: (conversation: ConversationTarget) => Promise<ConversationRead>,
  studioState: Connection["state"] = { kind: "live" },
  { hereAsks, ui = conversationUi }: { hereAsks?: ConversationAsks; ui?: QuarkUiModule } = {},
) {
  const pieces = farPieces(snapshot, studioState, hereAsks);
  const { hereAgents, here, studio, area } = pieces;
  saveArea(area);
  await act(async () =>
    root.render(
      <MatterApp
        bridge={here.bridge}
        agentBridge={hereAgents.agent}
        elsewhere={[studio]}
        loadQuark={async () => ui}
      />,
    ),
  );
  await act(async () => {});
  const view = await openFar();
  return { ...pieces, view };
}
const FAR_ADDRESS = {
  kind: "helper",
  parent: { kind: "computer", device: FAR_DEVICE, tree: FAR_TREE },
  helper: FAR_TREE,
} as const;

test("a helper's row on the Studio opens its conversation there, in the Studio's scope, at the Studio's address for it, and what is written in it goes to the Studio", async () => {
  const { view, read, sent, hereAgents } = await farRow(
    async (conversation): Promise<ConversationRead> =>
      conversation.kind === "helper" && conversation.helper === FAR_TREE
        ? {
            ok: true,
            address: FAR_ADDRESS,
            snapshot: {
              seq: 0,
              feed: "f",
              last: 0,
              older: {},
              state: READY,
              entries: [
                {
                  kind: "message",
                  id: "s-1",
                  at: 1,
                  from: { kind: "person" },
                  text: "Fixed it on the Studio",
                  delivery: { state: "accepted" },
                },
              ],
            },
            asks: { approvals: [], questions: [] },
          }
        : { ok: false, problem: { code: "AGENT_NOT_OPEN", message: "Not open" } },
  );
  // Asked of the Studio, at its address for it: the tree this computer started there.
  expect(read).toContainEqual(FAR_ADDRESS);
  expect(view?.textContent).toContain("Fixed it on the Studio");
  // Written in it, it goes to the Studio, never here.
  const field = await messageBox(view as HTMLElement, "Message Fix the build");
  await writeIn(field, "And the tests");
  await act(async () => view?.querySelector<HTMLElement>('button[aria-label="Send"]')?.click());
  await act(async () => {});
  expect(sent).toEqual([{ to: FAR_ADDRESS, text: "And the tests" }]);
  expect(hereAgents.sent).toEqual([]);
});

const NO_ASKS: ConversationAsks = { approvals: [], questions: [] };
/** The Studio's read of its helpers: the far helper's conversation as
 * `entries` and `asks` say. */
const studioReads =
  (entries: AgentEntry[], asks: ConversationAsks = NO_ASKS) =>
  async (conversation: ConversationTarget): Promise<ConversationRead> => {
    if (conversation.kind !== "helper" || conversation.parent.kind !== "computer")
      return { ok: false, problem: { code: "AGENT_NOT_OPEN", message: "Not open" } };
    if (conversation.helper !== FAR_TREE)
      return { ok: false, problem: { code: "AGENT_NOT_OPEN", message: "Not open" } };
    return {
      ok: true,
      address: { kind: "helper", parent: conversation.parent, helper: conversation.helper },
      snapshot: { seq: 0, state: READY, entries, feed: "f", last: 0, older: {} },
      asks,
    };
  };
const answerOf = (id: string, text: string): AgentEntry => ({
  kind: "reply",
  id,
  at: 1,
  turn: "t1",
  text,
});
const approvalOf = (id: string, title: string, askedAt = Date.now()) => ({
  id,
  askedAt,
  title,
  toolKind: "delete" as const,
  options: [
    { id: "yes", name: "Allow once", kind: "allow_once" as const },
    { id: "no", name: "Decline", kind: "reject_once" as const },
  ],
});

test("a helper's column on the Studio shows the Studio's own card, never an older one this computer's conversation waits on", async () => {
  const { view } = await farRow(
    studioReads([answerOf("s-1", "Working on it")], {
      approvals: [approvalOf("s-a", "Delete the Studio's build")],
      questions: [],
    }),
    { kind: "live" },
    {
      hereAsks: {
        approvals: [approvalOf("h-a", "Delete this computer's build", Date.now() - 60_000)],
        questions: [],
      },
    },
  );
  expect(view?.textContent).toContain("Delete the Studio's build");
  expect(view?.textContent).not.toContain("Delete this computer's build");
});

test("a path in the Studio's answer follows the Studio's own rule from here, which opens nowhere, never this computer's quark's file opening", async () => {
  const quarkOpened: unknown[] = [];
  const opensFiles: QuarkUiModule = {
    default: defineUi({
      views,
      components: {
        thread: ({ params }) => (
          <AgentConversation
            agent={{ key: params.id ?? "t1", name: "Thread" }}
            onOpenLink={() => {}}
            onOpenFile={(file) => void quarkOpened.push(file)}
          />
        ),
      },
    }),
  };
  const { view } = await farRow(
    studioReads([answerOf("s-1", "See `src/a.ts:42:7`.")]),
    { kind: "live" },
    { ui: opensFiles },
  );
  // Another computer's file can't open in an app of its computer from this
  // page (`ConversationHost.away`): its path is words, and no press opens one here.
  expect(view?.textContent).toContain("src/a.ts:42:7");
  const path = view?.querySelector<HTMLButtonElement>("button.conversation-path");
  await act(async () => path?.click());
  expect(path).toBeNull();
  expect(quarkOpened).toEqual([]);
});
