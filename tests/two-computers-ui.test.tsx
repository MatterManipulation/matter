// @vitest-environment jsdom

import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { AgentConversation, ProblemNotice } from "@matter/ui";
import {
  ConversationHostContext,
  GluonHostContext,
  QuarkScopeContext,
  QuarkWindowContext,
} from "@matter/ui/host";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { act, useContext, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ComputersView } from "../src/contract/computers.ts";
import { saveArea, savedArea } from "../src/home/window-area.ts";
import { MatterApp, MatterWorkspace } from "../src/renderer/App.tsx";
import { deviceOf } from "../src/renderer/bridges.ts";
import { type Connection, connections, ownConnection } from "../src/renderer/connections.ts";
import { didntAnswer, notSent } from "../src/renderer/reach.ts";
import { connectionsAtom, ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { windowAreaAtom } from "../src/renderer/use-window-area.ts";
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
import type { WindowReply } from "../src/sdk/windows.ts";
import { keptDraft } from "../src/ui/conversation/kept-drafts.ts";
import { agentBridge, desktopBridge, noConversation } from "./bridge-fixture.ts";
import { layoutStubs, messageBox, writeIn } from "./message-box-fixture.ts";
import { HERE, quarkWindow } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

const STUDIO = "00000000-0000-4000-8000-0000000000aa";
const MATTER = { kind: "matter" } as const;
const views = defineViews({
  thread: { title: "Thread", params: Schema.Struct({ id: Schema.optionalKey(Schema.String) }) },
});

/** A thread view: it sends to its thread and shows a file of it, as Code's
 * does, and holds one of its own quark's gluons, as a thread holds its terminal. */
function ThreadView({ params, client }: PlaceProps<typeof views, "thread">) {
  const port = useContext(QuarkWindowContext);
  const gluons = useContext(GluonHostContext);
  const conversations = useContext(ConversationHostContext);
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
      <button type="button" onClick={() => client.openSettings()}>
        Its settings
      </button>
      <button type="button" onClick={() => conversations?.openAllowed()}>
        Its allowed actions
      </button>
      <output aria-label="Held terminal">{held}</output>
      <output aria-label="Remembered model">
        {conversations?.agentChoices?.get("opencode")?.model ?? "none"}
      </output>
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
  const seen: string[][] = [];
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
    seen: async (ids) => void seen.push(ids),
    ...overrides,
  });
  return { bridge, calls, watched, seen };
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

test("a window whose computer isn't connected names it while it is added here, isn't brought back once it isn't, and shows its quark once the page holds its connection", async () => {
  const added = { id: STUDIO, name: "studio", origin: "https://studio.example.ts.net:4000" };
  const reaching = (computers: (typeof added)[]) =>
    computer(code("code-here", "r1"), {
      computers: {
        ...desktopBridge().computers,
        snapshot: async () => ({ ok: true, computers }),
        // Asleep: no ticket comes while the test looks, so it is still connecting.
        ticket: () => new Promise(() => {}),
      },
    });
  const atThread = () =>
    saveArea(
      navigated(started([quarkWindow("code", 1, STUDIO)]), "quark:code", {
        view: "thread",
        params: { id: "t1" },
      }),
    );
  const draw = async (bridge: DesktopBridge, elsewhere: Connection[] = []) => {
    await act(async () => root.unmount());
    root = createRoot(container);
    await act(async () =>
      root.render(
        <MatterApp bridge={bridge} elsewhere={elsewhere} loadQuark={async () => threadUi} />,
      ),
    );
    await act(async () => {});
    return windows()[0];
  };

  atThread();
  const asleep = await draw(reaching([added]).bridge);
  expect(asleep?.textContent).toContain("Connecting to studio");
  // Not this computer's Code at its place: nothing of it is drawn there.
  expect(inWindow(asleep, "Send in t1")).toBeUndefined();
  // A saved window of a computer no longer added here is dropped with its
  // place: nothing waits for it, and no state says it was removed.
  atThread();
  expect(await draw(reaching([]).bridge)).toBeUndefined();
  expect(container.textContent).not.toContain("removed");
  // Saved so as the page goes.
  await act(async () => root.unmount());
  root = createRoot(container);
  expect(savedArea().computers).toEqual({});

  const here = reaching([added]);
  const { studio, elsewhere } = studioComputer();
  atThread();
  const back = await draw(here.bridge, [elsewhere]);
  await act(async () => inWindow(back, "Send in t1")?.click());
  expect(studio.calls).toEqual([{ thread: "t1" }]);
  expect(here.calls).toEqual([]);
});

test("the model and effort a picker remembers are its own computer's: each computer's window offers what that computer's agents last picked", async () => {
  const remembering = (model: string) => ({
    agentPreferences: {
      ...desktopBridge().agentPreferences,
      snapshot: {
        ok: true as const,
        preferences: { agentChoices: [{ engine: "opencode" as const, choices: { model } }] },
      },
    },
  });
  const here = computer(code("code-here", "r1"), remembering("only-here"));
  const { elsewhere } = studioComputer(code("code-studio", "r2"), remembering("only-studio"));
  const thread = { view: "thread", params: { id: "t1" } };
  const area = started([quarkWindow("code", 1, HERE), quarkWindow("code", 2, STUDIO)]);
  saveArea(navigated(navigated(area, "quark:code", thread), "quark:code#2", thread));
  await act(async () =>
    root.render(
      <MatterApp bridge={here.bridge} elsewhere={[elsewhere]} loadQuark={async () => threadUi} />,
    ),
  );
  await act(async () => {});
  const remembered = windows().map(
    (window) => window.querySelector('[aria-label="Remembered model"]')?.textContent,
  );
  expect(remembered).toEqual(["only-here", "only-studio"]);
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

test("in another computer's window, Start again starts that computer's quark, never this one's", async () => {
  const startedAgain: string[] = [];
  const here = computer(code("code-here", "r1"), {
    quarks: {
      ...desktopBridge().quarks,
      startAgain: async (id) => {
        startedAgain.push(`here ${id}`);
        return { ok: false, problem: { message: "Not this one" } };
      },
    },
  });
  const failed = { ...code("code-studio", "r2"), status: "failed", error: "It stopped." };
  const { studio, elsewhere } = studioComputer(failed as QuarkDescriptor, {
    quarks: {
      ...desktopBridge().quarks,
      startAgain: async (id) => {
        startedAgain.push(`studio ${id}`);
        return { ok: false, problem: { message: "Not now" } };
      },
    },
  });
  saveArea(started([quarkWindow("code", 1, STUDIO)]));
  await act(async () =>
    root.render(
      <MatterApp bridge={here.bridge} elsewhere={[elsewhere]} loadQuark={async () => threadUi} />,
    ),
  );
  await act(async () => {});
  await act(async () => inWindow(windows()[0], "Start again")?.click());
  expect(startedAgain).toEqual(["studio code"]);
  expect(studio.calls).toEqual([]);
});

test("in another computer's window, Ask Matter to fix it opens Matter's conversation on that computer, the problem in its box, never this one's", async () => {
  const here = computer(code("code-here", "r1"));
  const failed = { ...code("code-studio", "r2"), status: "failed", error: "It stopped." };
  const { elsewhere } = studioComputer(failed as QuarkDescriptor);
  saveArea(started([quarkWindow("code", 1, STUDIO)]));
  await act(async () =>
    root.render(
      <MatterApp bridge={here.bridge} elsewhere={[elsewhere]} loadQuark={async () => threadUi} />,
    ),
  );
  await act(async () => {});
  await act(async () => inWindow(windows()[0], "Ask Matter to fix it")?.click());
  await act(async () => {});
  expect(keptDraft(STUDIO, MATTER).text).toContain("It stopped.");
  expect(keptDraft(HERE, MATTER).text).toBe("");
  expect(windows().map((each) => each.getAttribute("aria-label"))).toContain("Matter · studio");
});

test("another computer's quark's settings, and its conversation's links to Settings, open Settings at that computer", async () => {
  toast.dismiss();
  const here = computer(code("code-here", "r1"));
  // The Studio's Code is another version under the same ID: its page tells it apart.
  const studios = code("code-studio", "r2");
  const { elsewhere } = studioComputer({
    ...studios,
    manifest: { ...studios.manifest, version: "2.0.0" },
  });
  saveArea(started([quarkWindow("code", 1, STUDIO)]));
  await act(async () =>
    root.render(
      <MatterApp bridge={here.bridge} elsewhere={[elsewhere]} loadQuark={async () => threadUi} />,
    ),
  );
  await act(async () => {});
  const settingsWindow = () =>
    windows().find((each) => each.getAttribute("aria-label") === "Settings");
  await act(async () => inWindow(windows()[0], "Its settings")?.click());
  expect(settingsWindow()?.textContent).toContain("Version2.0.0");
  await act(async () => inWindow(windows()[0], "Its allowed actions")?.click());
  expect(settingsWindow()?.querySelector('[aria-label="Computer: studio"]')).not.toBeNull();
  expect(toast.getToasts()).toEqual([]);
});

test("Show data folder on the Studio's quark's page opens Matter's chooser at its folder on the Studio, and asks the Studio's desktop nothing", async () => {
  const folder = "/home/studio/.matter/quarks/code";
  const listed: (string | undefined)[] = [];
  const desktopAsked: string[] = [];
  const studios = code("code-studio", "r2");
  const { elsewhere } = studioComputer(studios, {
    quarks: {
      ...desktopBridge().quarks,
      snapshot: async () => ({
        installed: [
          {
            id: "code",
            installation: "code-studio",
            title: "Code",
            version: "1.0.0",
            summary: "Code for tests.",
            enabled: true,
            revision: "r2",
            source: { kind: "folder", path: "/quarks/code" },
            dataFolder: folder,
          },
        ],
        building: [],
        failed: [],
      }),
    },
    folders: {
      list: async ({ path }) => {
        listed.push(path);
        return {
          path: "/home/studio/.matter/quarks",
          parent: "/home/studio/.matter",
          home: "/home/studio",
          separator: "/",
          entries: [{ name: "code", path: folder, kind: "folder" }],
        };
      },
    },
    showInFolder: async (path) => void desktopAsked.push(path),
  });
  saveArea(started([quarkWindow("code", 1, STUDIO)]));
  await act(async () =>
    root.render(
      <MatterApp
        bridge={computer(code("code-here", "r1")).bridge}
        elsewhere={[elsewhere]}
        loadQuark={async () => threadUi}
      />,
    ),
  );
  await act(async () => {});
  await act(async () => inWindow(windows()[0], "Its settings")?.click());
  await act(async () => {});
  const settings = windows().find((each) => each.getAttribute("aria-label") === "Settings");
  await act(async () => inWindow(settings, "Show data folder")?.click());
  await act(async () => {});
  const chooser = document.querySelector(".chooser-sheet");
  expect(chooser?.querySelector("h2")?.textContent).toBe("code on studio");
  expect(listed).toEqual([`${folder}/..`]);
  expect(chooser?.querySelector('[aria-current="true"]')?.textContent).toBe("code");
  expect(desktopAsked).toEqual([]);
  expect(document.body.textContent).not.toContain("This is done in Matter on");
});

test("a quark's settings and its conversation's links, pressed while its computer is away, open Settings there, held under the away line", async () => {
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
  const away: Connection = { ...elsewhere, state: { kind: "away" } };
  saveArea(started([quarkWindow("code", 1, STUDIO)]));
  await act(async () =>
    root.render(
      <MatterApp bridge={here.bridge} elsewhere={[away]} loadQuark={async () => threadUi} />,
    ),
  );
  await act(async () => {});
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const settingsWindow = () =>
      windows().find((each) => each.getAttribute("aria-label") === "Settings");
    const heldThere = () =>
      [
        settingsWindow()?.querySelector<HTMLFieldSetElement>("fieldset.settings-content")?.disabled,
        settingsWindow()?.querySelector(".settings-head [data-away-status]:not([data-leaving])") !==
          null,
      ] as const;
    await act(async () => inWindow(windows()[0], "Its settings")?.click());
    await act(async () => void vi.advanceTimersByTime(2_000));
    expect(heldThere()).toEqual([true, true]);
    await act(async () => inWindow(windows()[0], "Its allowed actions")?.click());
    await act(async () => void vi.advanceTimersByTime(2_000));
    expect(settingsWindow()?.querySelector('[aria-label="Computer: studio"]')).not.toBeNull();
    expect(heldThere()).toEqual([true, true]);
  } finally {
    vi.useRealTimers();
  }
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
  /** That computer's journal changed, as its news says, numbered `seq`. */
  const changes = (seq: number, entries: AgentEntry[]) =>
    act(async () => {
      for (const listener of listeners)
        listener({
          type: "change",
          address: { kind: "quark", installation, key, record: `${installation}-life` },
          change: { seq, feed: "f", entries },
        });
    });
  return { agent, sent, holds, changes };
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

test("Matter's menu shows Code once and opens it on this computer; its window's head names that computer in words, and the palette opens the Studio's copy in a window of its own", async () => {
  const here = computer(code("code-here", "r1"));
  const { studio, elsewhere } = studioComputer();
  await act(async () =>
    root.render(
      <MatterApp bridge={here.bridge} elsewhere={[elsewhere]} loadQuark={async () => threadUi} />,
    ),
  );
  await act(async () => {});
  const mark = container.querySelector<HTMLElement>(
    'button[aria-haspopup="menu"][aria-label^="Matter"]',
  );
  // The empty screen opens it by itself.
  if (mark?.getAttribute("aria-expanded") !== "true") await act(async () => mark?.click());
  const tiles = [...document.querySelectorAll<HTMLElement>(".nucleus-tile")];
  expect(tiles.map((tile) => tile.textContent)).toEqual(["Code"]);
  // With two computers, the tile's own tooltip names the one it opens on, as Matter's tooltips say it.
  expect(tiles[0]?.hasAttribute("title")).toBe(false);
  await act(async () => tiles[0]?.focus());
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Code, on computer");
  await act(async () => tiles[0]?.click());
  await act(async () => {});
  const [window] = windows();
  await act(async () => inWindow(window, "Send in ")?.click());
  expect(here.calls).toEqual([{ thread: undefined }]);

  // The window's title names the computer it shows, and no control changes it.
  expect(window?.querySelector("header .window-title-on")?.textContent).toBe(" · computer");
  expect(window?.querySelector('header button[aria-label^="Computer"]')).toBeNull();
  // Search lists each computer's copy by its name; the Studio's opens there.
  await act(async () => mark?.click());
  await act(async () =>
    document.querySelector<HTMLElement>('button[role="menuitem"][aria-label="Search"]')?.click(),
  );
  const rows = () =>
    [...document.querySelectorAll<HTMLElement>('.palette [role="group"] [role="option"]')].filter(
      (row) => /^Code(computer|studio)$/.test(row.textContent ?? ""),
    );
  expect(rows().map((row) => row.textContent)).toEqual(["Codecomputer", "Codestudio"]);
  await act(async () => rows()[1]?.click());
  await act(async () => {});
  expect(windows().map((each) => each.getAttribute("aria-label"))).toEqual([
    "Code · computer",
    "Code 2 · studio",
  ]);
  await act(async () => inWindow(windows()[1], "Send in ")?.click());
  expect(studio.calls).toEqual([{ thread: undefined }]);
  expect(here.calls).toHaveLength(1);
});

test("a quark only the Studio has names the Studio in its title and in Search, and one only this computer has names none", async () => {
  const mine = code("notes-here", "r1");
  const here = computer({ ...mine, manifest: { ...mine.manifest, id: "notes", title: "Notes" } });
  const { elsewhere } = studioComputer();
  saveArea(started([quarkWindow("notes", 1, HERE), quarkWindow("code", 1, STUDIO)]));
  await act(async () =>
    root.render(
      <MatterApp bridge={here.bridge} elsewhere={[elsewhere]} loadQuark={async () => threadUi} />,
    ),
  );
  await act(async () => {});
  expect(windows().map((each) => each.getAttribute("aria-label"))).toEqual([
    "Notes",
    "Code · studio",
  ]);
  await act(async () =>
    container
      .querySelector<HTMLElement>('button[aria-haspopup="menu"][aria-label^="Matter"]')
      ?.click(),
  );
  await act(async () =>
    document.querySelector<HTMLElement>('button[role="menuitem"][aria-label="Search"]')?.click(),
  );
  const rows = [...document.querySelectorAll<HTMLElement>('.palette [role="option"]')]
    .map((row) => row.textContent)
    .filter((text) => /^(Code|Notes)(studio|computer)?$/.test(text ?? ""));
  expect(rows).toEqual(["Notes", "Codestudio"]);
});

test("with one computer, no window's head names a computer", async () => {
  const here = computer(code("code-here", "r1"));
  saveArea(started([quarkWindow("code", 1, HERE)]));
  await act(async () =>
    root.render(<MatterApp bridge={here.bridge} loadQuark={async () => threadUi} />),
  );
  await act(async () => {});
  expect(windows()).toHaveLength(1);
  expect(container.querySelector('button[aria-label^="Computer: "]')).toBeNull();
  expect(container.querySelector(".window-title-on")).toBeNull();
});

test("the Studio's Code in front is in front on the Studio alone: this computer hears none of its quarks is", async () => {
  const fronts = (bridge: DesktopBridge, heard: (string | null)[]) => ({
    notifications: {
      ...bridge.notifications,
      inFront: async (quark: string | null) => void heard.push(quark),
    },
  });
  const hereHeard: (string | null)[] = [];
  const studioHeard: (string | null)[] = [];
  const here = computer(code("code-here", "r1"), fronts(desktopBridge(), hereHeard));
  const { elsewhere } = studioComputer(undefined, fronts(desktopBridge(), studioHeard));
  saveArea(started([quarkWindow("code", 1, STUDIO)]));
  await act(async () =>
    root.render(
      <MatterApp bridge={here.bridge} elsewhere={[elsewhere]} loadQuark={async () => threadUi} />,
    ),
  );
  await act(async () => {});
  expect(studioHeard.at(-1)).toBe("code");
  expect(hereHeard.at(-1)).toBeNull();
});

test("two windows of the Studio's Code share one set of watched gluons there, and hold the Studio's Code seen", async () => {
  const here = computer(code("code-here", "r1"));
  const { studio, elsewhere } = studioComputer();
  const at = (id: string) => ({ view: "thread", params: { id } });
  saveArea(
    navigated(
      navigated(
        started([quarkWindow("code", 1, STUDIO), quarkWindow("code", 2, STUDIO)]),
        "quark:code",
        at("t1"),
      ),
      "quark:code#2",
      at("t2"),
    ),
  );
  await act(async () =>
    root.render(
      <MatterApp bridge={here.bridge} elsewhere={[elsewhere]} loadQuark={async () => threadUi} />,
    ),
  );
  await act(async () => {});
  expect(windows()).toHaveLength(2);
  expect(
    studio.watched
      .at(-1)
      ?.map((each) => each.id)
      .sort(),
  ).toEqual(["term-t1", "term-t2"]);
  expect(studio.seen.at(-1)).toEqual(["code"]);
  expect(here.seen.at(-1) ?? []).toEqual([]);
});

test("a picture sent in the Studio's thread is drawn from the Studio", async () => {
  layoutStubs();
  const picture: AgentEntry = {
    kind: "message",
    id: "m1",
    at: 1,
    from: { kind: "person" },
    text: "This one",
    attachments: [{ id: "a1", name: "shot.png", previewUrl: "/attachments/a1/shot.png" }],
    delivery: { state: "accepted" },
  };
  const studioAgents = agentsWith("code-studio", "t1", async () => ({ ok: true }), [picture]);
  const here = computer(code("code-here", "r1"));
  const { elsewhere } = studioComputer();
  saveArea(
    navigated(started([quarkWindow("code", 1, STUDIO)]), "quark:code", {
      view: "thread",
      params: { id: "t1" },
    }),
  );
  await act(async () =>
    root.render(
      <MatterApp
        bridge={here.bridge}
        elsewhere={[{ ...elsewhere, agent: studioAgents.agent }]}
        loadQuark={async () => conversationUi}
      />,
    ),
  );
  await act(async () => {});
  expect(windows()[0]?.querySelector(".conversation-attachment-image")?.getAttribute("src")).toBe(
    `/computers/${STUDIO}/attachments/a1/shot.png`,
  );
});

test("a picture sent in the Studio's thread opens large here, from the Studio", async () => {
  layoutStubs();
  const picture: AgentEntry = {
    kind: "message",
    id: "m1",
    at: 1,
    from: { kind: "person" },
    text: "This one",
    attachments: [{ id: "a1", name: "shot.png", previewUrl: "/attachments/a1/shot.png" }],
    delivery: { state: "accepted" },
  };
  const studioAgents = agentsWith("code-studio", "t1", async () => ({ ok: true }), [picture]);
  const here = computer(code("code-here", "r1"));
  const { elsewhere } = studioComputer();
  saveArea(
    navigated(started([quarkWindow("code", 1, STUDIO)]), "quark:code", {
      view: "thread",
      params: { id: "t1" },
    }),
  );
  await act(async () =>
    root.render(
      <MatterApp
        bridge={here.bridge}
        elsewhere={[{ ...elsewhere, agent: studioAgents.agent }]}
        loadQuark={async () => conversationUi}
      />,
    ),
  );
  await act(async () => {});
  const open = windows()[0]?.querySelector<HTMLElement>('button[aria-label="Open shot.png"]');
  await act(async () => open?.click());
  const viewer = document.querySelector('[role="dialog"][aria-label="shot.png"]');
  expect(viewer?.querySelector("img")?.getAttribute("src")).toBe(
    `/computers/${STUDIO}/attachments/a1/shot.png`,
  );
  expect(document.body.textContent).not.toContain("This is done in Matter on");
});

/** A page an agent showed in the Studio's thread, as its journal holds it. */
const studioPage: AgentEntry = {
  kind: "page",
  id: "p1",
  at: 2,
  turn: null,
  title: "Sales by month",
  html: "<p>Chart</p>",
  height: 240,
  agent: { id: "claude", name: "Claude" },
};

/** The Studio's thread holding an agent's page, opened in this page, whose
 * own computer serves pages into `served`: in Matter's window, or in a
 * browser (`inApp` false). */
async function studioThreadWithPage(inApp: boolean) {
  layoutStubs();
  const served: string[] = [];
  const pages = {
    ...desktopBridge().pages,
    show: async ({ html }: { html: string }) => {
      served.push(html);
      return `matter-page://${"0".repeat(32)}/`;
    },
  };
  const here = computer(code("code-here", "r1"), { inApp, pages });
  const studioAgents = agentsWith("code-studio", "t1", async () => ({ ok: true }), [studioPage]);
  const { elsewhere } = studioComputer();
  saveArea(
    navigated(started([quarkWindow("code", 1, STUDIO)]), "quark:code", {
      view: "thread",
      params: { id: "t1" },
    }),
  );
  await act(async () =>
    root.render(
      <MatterApp
        bridge={here.bridge}
        elsewhere={[{ ...elsewhere, agent: studioAgents.agent }]}
        loadQuark={async () => conversationUi}
      />,
    ),
  );
  await act(async () => {});
  return { served, figure: document.querySelector('figure[aria-label="Sales by month"]') };
}

test("a page an agent showed in the Studio's thread is drawn in Matter's window here, by this computer's own pages", async () => {
  const { served, figure } = await studioThreadWithPage(true);
  expect(served).toEqual(["<p>Chart</p>"]);
  expect(figure?.querySelector("webview")).not.toBeNull();
  expect(figure?.textContent).not.toContain("Web pages show");
});

test("in a browser, a page an agent showed in the Studio's thread still says where web pages show", async () => {
  const { served, figure } = await studioThreadWithPage(false);
  expect(served).toEqual([]);
  expect(figure?.textContent).toBe("Web pages show in Matter on studio.");
});

test("in a browser on this computer, an agent's page says where web pages show without claiming only", async () => {
  layoutStubs();
  const here = computer(code("code-here", "r1"), { inApp: false });
  const hereAgents = agentsWith("code-here", "t1", async () => ({ ok: true }), [studioPage]);
  saveArea(
    navigated(started([quarkWindow("code", 1, HERE)]), "quark:code", {
      view: "thread",
      params: { id: "t1" },
    }),
  );
  await act(async () =>
    root.render(
      <MatterApp
        bridge={here.bridge}
        agentBridge={hereAgents.agent}
        loadQuark={async () => conversationUi}
      />,
    ),
  );
  await act(async () => {});
  const figure = document.querySelector('figure[aria-label="Sales by month"]');
  expect(figure?.textContent).toBe("Web pages show in Matter on the computer.");
});

/** A thread view showing a failure nobody declared and a coded one, as a
 * quark shows them, and one drawn outside any quark's scope, as a part of
 * Matter's own in that computer's scope draws it. */
const failsUi: QuarkUiModule = {
  default: defineUi({
    views,
    components: {
      thread: () => (
        <div>
          <ProblemNotice problem={{ code: "UNEXPECTED", message: "Something went wrong." }} />
          <ProblemNotice
            problem={{ code: "FOLDER_MISSING", message: "That folder isn't there." }}
          />
          <QuarkScopeContext value={null}>
            <ProblemNotice problem={{ code: "UNEXPECTED", message: "Something went wrong." }} />
          </QuarkScopeContext>
        </div>
      ),
    },
  }),
};
/** Matter's log and Code's own as a computer's server reads them back. */
const matterLogOf = (lines: string[], codeLines: string[] = []) => ({
  matterLog: { read: async () => lines },
  quarkLogs: {
    read: async (quarkId: string) => (quarkId === "code" ? codeLines : []),
    subscribe: () => () => {},
    write: async () => {},
  },
});

async function failingIn(on: string, inApp = true) {
  const here = computer(code("code-here", "r1"), {
    inApp,
    ...matterLogOf(
      ["2026-11-23T09:00:00.000Z Here's own line"],
      ["2026-11-23T09:00:00.000Z error Code's own failure here"],
    ),
  });
  const { elsewhere } = studioComputer(
    undefined,
    matterLogOf(
      ["2026-11-23T10:00:00.000Z Unhandled rejection: lost", "  Error: lost"],
      ["2026-11-23T10:00:00.000Z error Code's own failure on the Studio"],
    ),
  );
  saveArea(started([quarkWindow("code", 1, on)]));
  await act(async () =>
    root.render(
      <MatterApp bridge={here.bridge} elsewhere={[elsewhere]} loadQuark={async () => failsUi} />,
    ),
  );
  await act(async () => {});
  return windows()[0];
}
/** A log over the windows, while it shows: Matter's or a quark's. */
const logSheet = () =>
  [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find((each) =>
    / log on /.test(each.querySelector("h2")?.textContent ?? ""),
  );
/** The window's `at`th Show the log pressed, and what it opened read. */
async function showLog(window: HTMLElement | undefined, at: number) {
  const buttons = [...(window?.querySelectorAll("button") ?? [])].filter(
    (each) => each.textContent === "Show the log",
  );
  await act(async () => buttons[at]?.click());
  await act(async () => {});
}

test("a failure nobody declared, in the Studio's quark window, names the Studio, and Show the log shows that quark's own log there; outside a quark's scope, Matter's; a coded one keeps its words", async () => {
  const window = await failingIn(STUDIO);
  const alerts = [...(window?.querySelectorAll('[role="alert"]') ?? [])];
  expect(alerts.map((each) => each.textContent)).toEqual([
    "Something went wrong on studio. Show the log",
    "That folder isn't there.",
    "Something went wrong on studio. Show the log",
  ]);
  await showLog(window, 0);
  expect(logSheet()?.querySelector("h2")?.textContent).toBe("Code's log on studio");
  expect(logSheet()?.querySelector('[role="log"]')?.textContent).toContain(
    "Code's own failure on the Studio",
  );
  await act(async () =>
    [...(logSheet()?.querySelectorAll("button") ?? [])]
      .find((each) => each.getAttribute("aria-label") === "Close")
      ?.click(),
  );
  expect(logSheet()).toBeUndefined();
  await showLog(window, 1);
  expect(logSheet()?.querySelector("h2")?.textContent).toBe("Matter's log on studio");
  expect(logSheet()?.querySelector('[role="log"]')?.textContent).toContain(
    "Unhandled rejection: lost",
  );
  expect(logSheet()?.textContent).not.toContain("Here's own line");
});

test("on a phone, a failure nobody declared names its computer, and Show the log shows the quark's own log there", async () => {
  const window = await failingIn(HERE, false);
  expect(window?.querySelector('[role="alert"]')?.textContent).toBe(
    "Something went wrong on computer. Show the log",
  );
  await showLog(window, 0);
  expect(logSheet()?.querySelector("h2")?.textContent).toBe("Code's log on computer");
  expect(logSheet()?.querySelector('[role="log"]')?.textContent).toContain(
    "Code's own failure here",
  );
});

test("in this computer's own window a failure nobody declared reads as it did, with nothing to show", async () => {
  const window = await failingIn(HERE);
  expect(window?.querySelector('[role="alert"]')?.textContent).toBe("Something went wrong.");
  expect(inWindow(window, "Show the log")).toBeUndefined();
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

test("an agent's list of windows names the computer of each window that isn't this one's, never this one's own", async () => {
  let answer: Parameters<DesktopBridge["answerWindows"]>[0] | undefined;
  const here = computer(code("code-here", "r1"), {
    answerWindows: (next) => {
      answer = next;
      return () => {};
    },
  });
  const { elsewhere } = studioComputer();
  saveArea(started([quarkWindow("code", 1, HERE), quarkWindow("code", 2, STUDIO)]));
  await act(async () =>
    root.render(
      <MatterApp bridge={here.bridge} elsewhere={[elsewhere]} loadQuark={async () => threadUi} />,
    ),
  );
  await act(async () => {});
  let listed: Promise<WindowReply> | undefined;
  await act(async () => {
    listed = answer?.({ action: "list" });
  });
  await act(async () => {});
  const reply = await listed;
  if (!reply?.ok || !("windows" in reply)) throw new Error("No list");
  // The same quark on both: the Studio's says so, this one's names nothing.
  expect(reply.windows.map(({ quark, computer }) => [quark, computer])).toEqual([
    ["code", undefined],
    ["code", "studio"],
  ]);
});

test("an agent's open naming the Studio opens the Studio's quark in this page, through this page's connection to it, leaving this computer's own as it is", async () => {
  let answer: Parameters<DesktopBridge["answerWindows"]>[0] | undefined;
  const here = computer(code("code-here", "r1"), {
    answerWindows: (next) => {
      answer = next;
      return () => {};
    },
  });
  const { elsewhere } = studioComputer();
  saveArea(started([quarkWindow("code", 1, HERE)]));
  await act(async () =>
    root.render(
      <MatterApp bridge={here.bridge} elsewhere={[elsewhere]} loadQuark={async () => threadUi} />,
    ),
  );
  await act(async () => {});
  // Asked first what an open of it is checked against: the Studio's Code as this page holds it.
  const held = await answer?.({ action: "views", quark: "code", computer: STUDIO });
  expect(held).toMatchObject({ ok: true, title: "Code", views: { thread: { title: "Thread" } } });
  expect(await answer?.({ action: "views", quark: "notes", computer: STUDIO })).toMatchObject({
    ok: false,
    code: "UNKNOWN_QUARK",
  });
  let opened: Promise<WindowReply> | undefined;
  await act(async () => {
    opened = answer?.({ action: "open", quark: "code", computer: STUDIO });
  });
  await act(async () => {});
  const reply = await opened;
  expect(reply).toMatchObject({ ok: true, window: { quark: "code", computer: "studio" } });
  // A window of its own in this page, beside this computer's Code, which stays.
  expect(windows()).toHaveLength(2);
  expect(windows()[1]?.getAttribute("aria-label")).toContain("studio");
});

test("an agent's list of windows names the computer of Matter's conversation and of Settings where it is another, connected or not", async () => {
  let answer: Parameters<DesktopBridge["answerWindows"]>[0] | undefined;
  const added = { id: STUDIO, name: "studio", origin: "https://studio.example.ts.net:4000" };
  const here = computer(code("code-here", "r1"), {
    answerWindows: (next) => {
      answer = next;
      return () => {};
    },
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [added] }),
      ticket: () => new Promise(() => {}),
    },
  });
  const listed = async () => {
    let asked: Promise<WindowReply> | undefined;
    await act(async () => {
      asked = answer?.({ action: "list" });
    });
    await act(async () => {});
    const reply = await asked;
    if (!reply?.ok || !("windows" in reply)) throw new Error("No list");
    return reply.windows.map(({ title, computer }) => [title, computer]);
  };
  // Matter's conversation at the Studio, which the page doesn't hold now.
  const area = started(["conversation"]);
  saveArea({ ...area, computers: { ...area.computers, conversation: STUDIO } });
  await act(async () =>
    root.render(<MatterApp bridge={here.bridge} elsewhere={[]} loadQuark={async () => threadUi} />),
  );
  await act(async () => {});
  expect(await listed()).toEqual([["Matter · studio", "studio"]]);
  // Its name is the way out: it leads to a computer that is connected.
  const name = windows()[0]?.querySelector<HTMLElement>('button[aria-label="Computer: studio"]');
  await act(async () => name?.click());
  const rows = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitemradio"]')];
  expect(rows.map((row) => row.getAttribute("aria-checked"))).toEqual(["true", "false"]);
  expect(rows.map((row) => row.textContent)).toEqual(["studio", "computerThis computer"]);
  await act(async () => rows[1]?.click());
  await act(async () => {});
  expect(windows()[0]?.querySelector(".conversation-window")).not.toBeNull();
  await act(async () => root.unmount());

  // Settings at the Studio, opened from its quark's window.
  root = createRoot(container);
  const { elsewhere } = studioComputer();
  saveArea(started([quarkWindow("code", 1, STUDIO)]));
  await act(async () =>
    root.render(
      <MatterApp bridge={here.bridge} elsewhere={[elsewhere]} loadQuark={async () => threadUi} />,
    ),
  );
  await act(async () => {});
  await act(async () => inWindow(windows()[0], "Its settings")?.click());
  await act(async () => {});
  expect(await listed()).toEqual([
    ["Code · studio", "studio"],
    ["Settings", "studio"],
  ]);
});

const FAR_TREE = "b".repeat(32);
const FAR_DEVICE = "0d9c3a4e-8f5b-4c1d-9a2e-6b7f8c9d0e1f";
/** The pieces of this computer's Code thread holding a helper's row on the
 * Studio, the Studio holding that helper's conversation as `snapshot` answers it. */
function farPieces(
  snapshot: (conversation: ConversationTarget) => Promise<ConversationRead>,
  studioState: Connection["state"] = { kind: "live" },
  hereAsks?: ConversationAsks,
  ended?: "done",
) {
  layoutStubs();
  const row: AgentEntry = {
    kind: "tool",
    id: "row-1",
    at: Date.now() - 60_000,
    turn: "t",
    title: "Fix the build",
    status: ended ? "completed" : "in_progress",
    subagent: {
      helper: { helper: FAR_TREE, on: { id: STUDIO, name: "studio", device: FAR_DEVICE } },
      description: "Fix the build",
      runs: { engine: "codex" },
      state: ended ?? "running",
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
  {
    hereAsks,
    ui = conversationUi,
    ended,
  }: { hereAsks?: ConversationAsks; ui?: QuarkUiModule; ended?: "done" } = {},
) {
  const pieces = farPieces(snapshot, studioState, hereAsks, ended);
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

test("a helper's row on the Studio opens to what the Studio says of it: gone there, it says so; away, the Studio's away line, never an empty column", async () => {
  const gone = await farRow(
    async (): Promise<ConversationRead> => ({
      ok: false,
      problem: { code: "CONVERSATION_GONE", message: "This conversation is gone." },
    }),
  );
  expect(gone.view?.textContent).toContain("This conversation is gone.");
  await act(async () => root.render(null));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    // Away, its bridge refuses each request at once, as a retired one does.
    const away = await farRow(() => Promise.reject(notSent({ id: STUDIO, name: "studio" })), {
      kind: "away",
    });
    await act(async () => void vi.advanceTimersByTime(2_000));
    expect(
      away.view?.querySelector(".conversation-subagent-head [data-away-status]")?.textContent,
    ).toContain("studio");
  } finally {
    vi.useRealTimers();
  }
});

test("a rested helper's row on the Studio opens to what the Studio keeps of it, with no box: one line says its agent can give it more work", async () => {
  const { view, read } = await farRow(
    async (): Promise<ConversationRead> => ({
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
    }),
    { kind: "live" },
    { ended: "done" },
  );
  expect(read).toContainEqual(FAR_ADDRESS);
  expect(view?.textContent).toContain("Fixed it on the Studio");
  expect(view?.querySelector('textarea[aria-label="Message Fix the build"]')).toBeNull();
  expect(view?.querySelector(".conversation-boxless")?.textContent).toBe(
    "Ended. Ask the lead agent to continue.",
  );
});

test("an ended far helper names its starter: the lead agent for Lead, or the starting subagent by name", async () => {
  const { FarHelperView } = await import("../src/ui/conversation/FarHelperView.tsx");
  const { ConversationHostContext } = await import("../src/ui/conversation/host.ts");
  const { conversationHost } = await import("./bridge-fixture.ts");
  const part = {
    kind: "tool" as const,
    key: "k1",
    work: [],
    call: {
      kind: "tool" as const,
      id: "row-1",
      at: 1,
      turn: "t",
      title: "Fix the build",
      status: "completed" as const,
      subagent: {
        helper: { helper: FAR_TREE, on: { id: STUDIO, name: "studio", device: FAR_DEVICE } },
        description: "Fix the build",
        runs: { engine: "codex" as const },
        state: "done" as const,
      },
    },
  };
  const far = part.call.subagent.helper;
  const host = conversationHost({
    onComputer: (_id, _name, draw) => ({ drawn: draw(null) }),
  });
  const baseHost = {
    ...host,
    connection: {
      ...host.connection,
      agent: agentBridge({
        conversation: {
          ...agentBridge().conversation,
          snapshot: async () => ({
            ok: true as const,
            address: FAR_ADDRESS,
            snapshot: { seq: 0, state: READY, entries: [], feed: "f", last: 0, older: {} },
            asks: { approvals: [], questions: [] },
          }),
        },
      }),
    },
  };
  const renderWith = async (starterRole: string) => {
    await act(async () =>
      root.render(
        <ConversationHostContext.Provider value={baseHost}>
          <FarHelperView
            part={part}
            far={far}
            starterRole={starterRole}
            covered={false}
            onOpenLink={() => {}}
            onBack={() => {}}
          />
        </ConversationHostContext.Provider>,
      ),
    );
    await act(async () => {});
    return container.querySelector(".conversation-boxless")?.textContent;
  };
  expect(await renderWith("Lead")).toBe("Ended. Ask the lead agent to continue.");
  expect(await renderWith("Planner")).toBe("Ended. Ask Planner to continue.");
});

test("a rested helper the Studio no longer keeps opens to one line saying so, with no box", async () => {
  const { view } = await farRow(
    async (): Promise<ConversationRead> => ({
      ok: false,
      problem: { code: "CONVERSATION_GONE", message: "This conversation is gone." },
    }),
    { kind: "live" },
    { ended: "done" },
  );
  expect(view?.textContent).toContain("It ended and is no longer kept on studio.");
  expect(view?.textContent).not.toContain("This conversation is gone.");
  expect(view?.querySelector("textarea")).toBeNull();
  expect(view?.querySelector(".conversation-boxless")).toBeNull();
});

test("a helper's column on the Studio, open while it rests, reads its new life there by itself when it works again, and keeps it once it ends again", async () => {
  const said = (id: string, text: string): AgentEntry => ({
    kind: "message",
    id,
    at: 1,
    from: { kind: "person" },
    text,
    delivery: { state: "accepted" },
  });
  // The Studio's journal of it: read live at first, numbered afresh once it
  // works again there.
  let studio = { seq: 7, entries: [said("s-1", "Fixed it on the Studio")] };
  const { view, read, hereAgents } = await farRow(async () => ({
    ok: true,
    address: FAR_ADDRESS,
    snapshot: {
      seq: studio.seq,
      state: READY,
      entries: studio.entries,
      feed: "f",
      last: 0,
      older: {},
    },
    asks: { approvals: [], questions: [] },
  }));
  expect(view?.textContent).toContain("Fixed it on the Studio");
  const rowAt = (state: "running" | "done"): AgentEntry => ({
    kind: "tool",
    id: "row-1",
    at: Date.now() - 60_000,
    turn: "t",
    title: "Fix the build",
    status: state === "running" ? "in_progress" : "completed",
    subagent: {
      helper: { helper: FAR_TREE, on: { id: STUDIO, name: "studio", device: FAR_DEVICE } },
      description: "Fix the build",
      runs: { engine: "codex" },
      state,
    },
  });
  const column = () => windows()[0]?.querySelector('[aria-label="Helper: Fix the build"]');
  // It ends: the line where its box was.
  await hereAgents.changes(1, [rowAt("done")]);
  expect(column()?.querySelector(".conversation-boxless")?.textContent).toBe(
    "Ended. Ask the lead agent to continue.",
  );
  // Its agent sends it more work: the Studio opens it again, its journal
  // numbered afresh, and the row works again here.
  studio = { seq: 1, entries: [...studio.entries, said("s-2", "Also ran the tests")] };
  const before = read.length;
  await hereAgents.changes(2, [rowAt("running")]);
  await act(async () => {});
  expect(read.length).toBeGreaterThan(before);
  expect(column()?.textContent).toContain("Also ran the tests");
  expect(column()?.querySelector(".conversation-boxless")).toBeNull();
  // It ends again: it stays as it is, the line back.
  await hereAgents.changes(3, [rowAt("done")]);
  expect(column()?.textContent).toContain("Also ran the tests");
  expect(column()?.querySelector(".conversation-boxless")?.textContent).toBe(
    "Ended. Ask the lead agent to continue.",
  );
});

/** The page's registry, to tell it what the reach would. */
let pageRegistry: AtomRegistry.AtomRegistry | undefined;
function HoldRegistry() {
  pageRegistry = useContext(RegistryContext);
  return null;
}

test("a helper's row on the Studio opened before this page reaches the Studio shows its conversation once the connection comes, with nothing else touching the column", async () => {
  const { hereAgents, here, studio, area } = farPieces(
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
  const device = deviceOf(here.bridge, hereAgents.agent);
  await act(async () =>
    root.render(
      <ShellAtoms
        device={device}
        held={connections(ownConnection(here.bridge, hereAgents.agent), [])}
        starting={[[windowAreaAtom, area]]}
      >
        <HoldRegistry />
        <MatterWorkspace device={device} loadQuark={async () => conversationUi} />
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
  const view = await openFar();
  expect(view?.textContent).toContain("This page doesn't reach studio");
  // The connection comes: the column shows the Studio's conversation by itself.
  await act(async () => {
    pageRegistry?.update(connectionsAtom, ({ here: own }) => connections(own, [studio]));
  });
  await act(async () => {});
  const [window] = windows();
  const shown = window?.querySelector<HTMLElement>('[aria-label="Helper: Fix the build"]');
  expect(shown?.textContent).toContain("Fixed it on the Studio");
});

const NO_ASKS: ConversationAsks = { approvals: [], questions: [] };
/** The Studio's read of its helpers: the far helper's conversation as
 * `entries` and `asks` say, and each of `children`, a helper it started there. */
const studioReads =
  (
    entries: AgentEntry[],
    asks: ConversationAsks = NO_ASKS,
    children: Record<string, AgentEntry[]> = {},
  ) =>
  async (conversation: ConversationTarget): Promise<ConversationRead> => {
    if (conversation.kind !== "helper" || conversation.parent.kind !== "computer")
      return { ok: false, problem: { code: "AGENT_NOT_OPEN", message: "Not open" } };
    const held = conversation.helper === FAR_TREE ? entries : children[conversation.helper];
    if (!held) return { ok: false, problem: { code: "AGENT_NOT_OPEN", message: "Not open" } };
    return {
      ok: true,
      address: { kind: "helper", parent: conversation.parent, helper: conversation.helper },
      snapshot: { seq: 0, state: READY, entries: held, feed: "f", last: 0, older: {} },
      asks: conversation.helper === FAR_TREE ? asks : NO_ASKS,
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

const CHILD = "c".repeat(32);
test("a helper the Studio's helper started opens as a helper, in the Studio's scope, at the Studio's address for it, under the same path", async () => {
  const child: AgentEntry = {
    kind: "tool",
    id: "row-c",
    at: Date.now() - 30_000,
    turn: "t1",
    title: "Fix the tests",
    status: "in_progress",
    subagent: {
      helper: CHILD,
      description: "Fix the tests",
      runs: { engine: "codex" },
      state: "running",
    },
  };
  const { view, read, sent } = await farRow(
    studioReads([answerOf("s-1", "Handing the tests on"), child], NO_ASKS, {
      [CHILD]: [answerOf("c-1", "Tests fixed on the Studio")],
    }),
  );
  const open = view?.querySelector<HTMLElement>('button[aria-label="Open Fix the tests"]');
  await act(async () => open?.click());
  await act(async () => {});
  const address = { kind: "helper", parent: FAR_ADDRESS.parent, helper: CHILD };
  expect(read).toContainEqual(address);
  const nested = view?.querySelector<HTMLElement>('[aria-label="Helper: Fix the tests"]');
  expect(nested?.textContent).toContain("Tests fixed on the Studio");
  expect(nested?.querySelector("header")?.textContent).toBe("Fix the tests");
  expect(nested?.querySelector('button[aria-label="Back to Fix the build"]')).not.toBeNull();
  // Its own box, which writes to it there.
  const field = await messageBox(nested as HTMLElement, "Message Fix the tests");
  await writeIn(field, "And the docs");
  await act(async () => nested?.querySelector<HTMLElement>('button[aria-label="Send"]')?.click());
  await act(async () => {});
  expect(sent).toEqual([{ to: address, text: "And the docs" }]);
});

test("a helper's row on the Studio opened first while the Studio is away reads nothing over its retired connection, says nothing is opening, and reads by itself once the Studio is back", async () => {
  const reads = studioReads([answerOf("s-1", "Fixed it on the Studio")]);
  const { hereAgents, here, studio, area } = farPieces(reads);
  // Away, its bridge refuses each request at once, as a retired one does.
  const overRetired: unknown[] = [];
  const away: Connection = {
    ...studio,
    state: { kind: "away" },
    agent: agentBridge({
      conversation: {
        ...noConversation,
        snapshot: (conversation) => {
          overRetired.push(conversation);
          return Promise.reject(notSent(studio.computer));
        },
        request: () => Promise.reject(notSent(studio.computer)),
        news: () => () => {},
      },
    }),
  };
  const device = deviceOf(here.bridge, hereAgents.agent);
  await act(async () =>
    root.render(
      <ShellAtoms
        device={device}
        held={connections(ownConnection(here.bridge, hereAgents.agent), [away])}
        starting={[[windowAreaAtom, area]]}
      >
        <HoldRegistry />
        <MatterWorkspace device={device} loadQuark={async () => conversationUi} />
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
  const view = await openFar();
  expect(overRetired).toEqual([]);
  expect(view?.innerHTML).not.toContain("Opening");
  // Back, with a new connection: the column reads by itself.
  await act(async () => {
    pageRegistry?.update(connectionsAtom, ({ here: own }) => connections(own, [studio]));
  });
  await act(async () => {});
  const [window] = windows();
  const shown = window?.querySelector<HTMLElement>('[aria-label="Helper: Fix the build"]');
  expect(shown?.textContent).toContain("Fixed it on the Studio");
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

/** Code with a first view of its own before its threads, as Code opens on
 * its home and shows each thread as another place. */
const homeAndThread = defineViews({
  home: { title: "Home", params: Schema.Struct({}) },
  thread: { title: "Thread", params: Schema.Struct({ id: Schema.optionalKey(Schema.String) }) },
});
const homeAndThreadUi: QuarkUiModule = {
  default: defineUi({
    views: homeAndThread,
    components: { home: () => <p>Code's home</p>, thread: () => <p>A thread</p> },
  }),
};
const codeWithHome = (installation: string, revision: string): QuarkDescriptor => {
  const quark = code(installation, revision);
  return { ...quark, manifest: { ...quark.manifest, views: viewsManifest(homeAndThread) } };
};

test("Code's tile brings its window at a thread forward, wherever the window is, and names the computer of the window it brings: pressed twice, still one window of each computer, none opened", async () => {
  const here = computer(codeWithHome("code-here", "r1"));
  const { elsewhere } = studioComputer(codeWithHome("code-studio", "r2"));
  const thread = { view: "thread", params: { id: "t1" } };
  // A Code window of each computer, each at a thread.
  const area = started([quarkWindow("code", 1, HERE), quarkWindow("code", 2, STUDIO)]);
  saveArea(navigated(navigated(area, "quark:code", thread), "quark:code#2", thread));
  await act(async () =>
    root.render(
      <MatterApp
        bridge={here.bridge}
        elsewhere={[elsewhere]}
        loadQuark={async () => homeAndThreadUi}
      />,
    ),
  );
  await act(async () => {});
  const press = async () => {
    const mark = container.querySelector<HTMLElement>(
      'button[aria-haspopup="menu"][aria-label="Matter"]',
    );
    if (mark?.getAttribute("aria-expanded") !== "true") await act(async () => mark?.click());
    const tile = [...document.querySelectorAll<HTMLElement>(".nucleus-tile")].find(
      (each) => each.textContent === "Code",
    );
    if (!tile) throw new Error("No Code tile");
    // What the tile says it opens, as its tooltip names it.
    await act(async () => tile.focus());
    said.push(document.querySelector('[role="tooltip"]')?.textContent ?? "");
    await act(async () => tile.click());
    await act(async () => {});
  };
  const said: string[] = [];
  /** The window the person is in. */
  const front = () =>
    windows()
      .find((window) => window.getAttribute("aria-current") === "true")
      ?.getAttribute("aria-label");
  await press();
  await press();
  expect(windows().map((window) => window.getAttribute("aria-label"))).toEqual([
    "Code · computer",
    "Code 2 · studio",
  ]);
  // The Studio's window was the one in use: the tile says the Studio, and brings it.
  expect(said).toEqual(["Code, on studio", "Code, on studio"]);
  expect(front()).toBe("Code 2 · studio");
});
