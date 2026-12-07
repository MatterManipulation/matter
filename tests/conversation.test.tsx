// @vitest-environment jsdom

import { ModalBackdrop, ModalPanel } from "@matter/ui";
import {
  ConversationHostContext,
  GluonHostContext,
  handIntoDraft,
  intoDraft,
} from "@matter/ui/host";
import { act, useContext, useLayoutEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentBridge, AgentEvent, AgentRequest } from "../src/agent/bridge.ts";
import { turnFailure } from "../src/agent/engine-failures.ts";
import type { PersonAct } from "../src/agent/protocol.ts";
import type { AgentView, EngineView, Entry, SessionView } from "../src/agent/view.ts";
import { Conversation as ConversationReader } from "../src/renderer/Conversation.tsx";
import { stepOf } from "../src/renderer/engine-standing.ts";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { scheduleCard } from "../src/server/agent-schedules.ts";
import { secretCard } from "../src/server/agent-secrets.ts";
import { desktopBridge } from "./bridge-fixture.ts";

function Conversation({
  agent,
  ...props
}: React.ComponentProps<typeof ConversationReader> & { agent: AgentBridge }) {
  return (
    <ShellAtoms bridge={desktopBridge()} agent={agent}>
      <Hosted>
        <ConversationReader {...props} />
      </Hosted>
    </ShellAtoms>
  );
}

/** Under the host a test drew, else one of the test's own computer, as
 * Matter's page always draws its conversation. */
function Hosted({ children }: { children: React.ReactNode }) {
  const outer = useContext(ConversationHostContext);
  const [own] = useState(() => conversationHost());
  return (
    <ConversationHostContext.Provider value={outer ?? own}>
      {children}
    </ConversationHostContext.Provider>
  );
}

import type { Attachment, AttachSource } from "../src/sdk/attachments.ts";
import {
  type ConfirmationRequest,
  type ConfirmationResolution,
  MATTER_REQUESTER,
  type RequestCaller,
} from "../src/sdk/confirmations.ts";
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import type { DictationState } from "../src/sdk/dictation.ts";
import type { GluonRef } from "../src/sdk/gluons.ts";
import { repeatText } from "../src/sdk/schedules.ts";
import { OTHER_BOX_WAIT_MS } from "../src/ui/conversation/outbox.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import {
  conversationHost,
  gluonHost,
  matterConversation,
  noBranching,
  noCopyBack,
  noSchedules,
  noTakeBack,
} from "./bridge-fixture.ts";
import {
  boxText,
  layoutStubs,
  messageBox,
  press as pressIn,
  writeIn,
} from "./message-box-fixture.ts";
import { useOwnHost } from "./own-host.ts";
import { HERE } from "./window-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  layoutStubs();
  // Only the waits: dates stay real.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete window.matterAgent;
  forgetConversations();
  vi.useRealTimers();
});
/** The moment a card's answers wait after it appears. */
const armed = () => act(async () => vi.advanceTimersByTime(700));

/** Claude as the window sees it once chosen: its setup, and the conversation on it. */
type Chosen = EngineView & Omit<SessionView, "engine">;

const ready: Chosen = {
  program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
  get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
  install: { state: "installed", version: "1.0.0" },
  auth: { state: "signedIn", label: "Claude Max" },
  signIn: { state: "idle" },
  connection: { state: "ready" },
  options: [
    {
      id: "model",
      name: "Model",
      current: "opus",
      values: [
        { value: "opus", name: "Opus" },
        { value: "sonnet", name: "Sonnet" },
      ],
    },
  ],
  running: false,
  queued: [],
  approvals: [],
  questions: [],
  commands: [],
};
const absent: Chosen = {
  ...ready,
  install: { state: "absent" },
  auth: { state: "unknown" },
  connection: { state: "needsSetup" },
  options: [],
};

/** An agent bridge the test drives: what it pushes, and what the window asked. */
function fakeBridge() {
  const asked: AgentRequest[] = [];
  const conversation = matterConversation();
  /** The person's acts, and the conversation each named. */
  const acts: { owner: ConversationAddress; act: PersonAct }[] = [];
  /** Main refuses what it is asked, as when the agent can't start. */
  const main = { refusing: false };
  let listener: ((event: AgentEvent) => void) | undefined;
  /** The view main would answer with: the last one pushed. */
  let current: AgentView | null = null;
  /** What the window asked main to keep, and the copies main opened. */
  const kept: AttachSource[] = [];
  const openedCopies: Pick<Attachment, "id" | "name">[] = [];
  const bridge: AgentBridge = {
    takeBack: noTakeBack,
    copyBack: noCopyBack,
    options: async () => ({ ok: true, options: { options: [] } }),
    draftTarget: async () => ({ kind: "matter" }),
    schedules: noSchedules,
    ...noBranching,
    request: async (request) => {
      if (main.refusing)
        return {
          ok: false,
          problem: { code: "AGENT_NOT_RUNNING", message: "Matter's agent isn't running" },
        };
      asked.push(request);
      return { ok: true };
    },
    conversation: conversation.group,
    // Main keeps everything but a file named refused.bin.
    attach: async (source) => {
      kept.push(source);
      const { name } = source;
      if (name === "refused.bin")
        return { ok: false, name, message: "refused.bin couldn't be read" };
      return {
        ok: true,
        attachment: {
          id: `7c6b1d1e-0000-4000-8000-00000000000${kept.length}`,
          name,
          kind: name.endsWith(".png") ? "image" : "file",
          type: name.endsWith(".png") ? "image/png" : "application/octet-stream",
          size: 3,
        },
      };
    },
    openAttachment: async (attachment) => {
      openedCopies.push(attachment);
      return { ok: true };
    },
    quarkAgents: { snapshot: async () => [], subscribe: () => () => {} },
    quarkActivity: { snapshot: async () => [], subscribe: () => () => {} },
    act: async (owner, done) => {
      if (main.refusing)
        return {
          ok: false,
          problem: { code: "AGENT_NOT_RUNNING", message: "Matter's agent isn't running" },
        };
      acts.push({ owner, act: done });
      return { ok: true };
    },
    apps: {
      open: async () => {
        throw new Error("No apps here");
      },
      call: async () => {
        throw new Error("No apps here");
      },
      close: async () => {},
      allowed: async () => [],
      onAllowed: () => () => {},
      revoke: async () => ({ ok: true }),
    },
    view: async () => current,
    subscribe(next) {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
  };
  conversation.answer = async () =>
    main.refusing
      ? {
          ok: false,
          problem: { code: "AGENT_NOT_RUNNING", message: "Matter's agent isn't running" },
        }
      : { ok: true };
  window.matterAgent = bridge;
  return {
    bridge,
    asked,
    /** What the conversation's window asked. */
    window: conversation.asked,
    conversation,
    acts,
    main,
    kept,
    openedCopies,
    push: (event: AgentEvent | { type: "entries"; entries: Entry[]; reset: boolean }) =>
      act(async () => {
        if (event.type === "entries") return conversation.entries(event.entries, event.reset);
        if (event.type === "view") {
          current = event.view;
          conversation.view(event.view);
        }
        listener?.(event);
      }),
    view: (engine: Chosen | null, partial: Partial<Chosen> = {}) =>
      act(async () => {
        current = agentView(engine && { ...engine, ...partial });
        conversation.view(current);
        listener?.({ type: "view", view: current });
      }),
    /** The agent's view arrives before its conversation's news, as over a
     * network: the conversation hears of it only at `tell`. */
    viewFirst: async (engine: Chosen) => {
      const view = agentView(engine);
      await act(async () => {
        current = view;
        listener?.({ type: "view", view });
      });
      return { tell: () => act(async () => conversation.view(view)) };
    },
  };
}

/** Links the window asked the browser to open. */
let opened: string[] = [];

/** Dictation off: these conversations have no mic. */
const DICTATION_OFF: DictationState = {
  card: { kind: "none" },
  model: { kind: "absent" },
  key: { choice: "off" },
  available: true,
};

/** The agent as Matter's window keeps it, for one rendered tree. */
const useStore = (bridge: AgentBridge) => useState(() => bridge)[0];

/** The conversation as Matter's window draws it, with what its page gives it. */
function WindowedBody({
  focus,
}: {
  agent: AgentBridge;
  focus?: number;
  dictation?: DictationState;
  confirmations?: DesktopBridge["confirmations"];
}) {
  const host = useOwnHost({
    bridge: {
      openExternal: async (url: string) => void opened.push(url),
    } as unknown as DesktopBridge,
    allowed: false,
  });
  return (
    <ConversationHostContext.Provider value={host}>
      <ConversationReader
        openExternal={(url) => void opened.push(url)}
        {...(focus !== undefined ? { focus } : {})}
      />
    </ConversationHostContext.Provider>
  );
}

function Windowed(props: React.ComponentProps<typeof WindowedBody>) {
  const [channel] = useState(() => {
    let shown = props.dictation ?? DICTATION_OFF;
    const listeners = new Set<(state: DictationState) => void>();
    return {
      snapshot: async () => shown,
      subscribe: (listener: (state: DictationState) => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      push(state: DictationState) {
        shown = state;
        for (const listener of listeners) listener(state);
      },
    };
  });
  useLayoutEffect(() => channel.push(props.dictation ?? DICTATION_OFF), [channel, props.dictation]);
  const [bridge] = useState(() => desktopBridge());
  bridge.dictation = { ...bridge.dictation, ...channel };
  if (props.confirmations) bridge.confirmations = props.confirmations;
  return (
    <ShellAtoms bridge={bridge} agent={props.agent}>
      <WindowedBody {...props} />
    </ShellAtoms>
  );
}

function Harness({
  bridge,
  confirmations,
}: {
  bridge: AgentBridge;
  confirmations?: DesktopBridge["confirmations"];
}) {
  return <Windowed agent={useStore(bridge)} {...(confirmations ? { confirmations } : {})} />;
}

/** The conversation, its computer's requests waiting being `confirmations`. */
async function show(bridge: AgentBridge, confirmations?: DesktopBridge["confirmations"]) {
  opened = [];
  await act(async () =>
    root.render(<Harness bridge={bridge} {...(confirmations ? { confirmations } : {})} />),
  );
}

/** A button by what a person reads on it, or hears: its text or its label. */
/** What the person sees: nothing inside a hidden element. */
const shown = <T extends Element>(items: Iterable<T>) =>
  [...items].filter((item) => !item.closest("[hidden]"));
const button = (name: string) =>
  shown(container.querySelectorAll("button")).find(
    (item) => item.textContent === name || item.getAttribute("aria-label") === name,
  ) ?? null;
/** A button whose text includes `text`, as a row with a mark before its title. */
const buttonWith = (text: string) =>
  shown(container.querySelectorAll("button")).find((item) => item.textContent?.includes(text)) ??
  null;
const statuses = () =>
  shown(container.querySelectorAll('[role="status"]')).map((item) =>
    item.getAttribute("aria-label"),
  );
const click = (element: Element | null) =>
  act(async () => {
    if (!element) throw new Error("Nothing to click");
    (element as HTMLElement).click();
  });
/** The message box. */
const input = () => messageBox(container, "Message Matter");
/** What the box holds, as it reads. */
const draft = async () => boxText(await input());
const blocked = async () => (await input()).disabled;
const prompt = async () => (await input()).placeholder;

/** Puts `text` in the input, the caret at its end, as typing does. */
const write = async (text: string) => writeIn(await input(), text);

async function type(text: string) {
  await write(text);
  await press("Enter");
}

/** A key as the browser takes it. */
const press = async (key: string) => pressIn(await input(), key);
/** The agent's chip in the message box's row, which opens its picker. */
const picker = () => button("Agent and model");
/** What the open picker offers in `group` (the rail's agents, the models, the
 * efforts), by name, opened first if shut. */
async function inPicker(group: string, name: string) {
  if (picker()?.getAttribute("aria-expanded") !== "true") await click(picker());
  return (
    [
      ...container.querySelectorAll<HTMLElement>(
        `[role="dialog"][aria-label="Agent and model"] [role="radiogroup"][aria-label="${group}"] [role="radio"]`,
      ),
    ].find(
      (item) =>
        (item.querySelector(".matter-menu-name")?.textContent ??
          item.getAttribute("aria-label")) === name,
    ) ?? null
  );
}

/** The window's words as a person sees them: not what only a screen reader hears. */
function onScreen() {
  const copy = container.cloneNode(true) as HTMLElement;
  for (const region of copy.querySelectorAll('[aria-live="polite"]')) region.remove();
  return copy.textContent ?? "";
}

/** The agent's view with Claude chosen as `claude` says, Codex not on this computer,
 * or nothing chosen. */
function agentView(claude: Chosen | null): AgentView {
  const notDownloaded: EngineView = {
    program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
    get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
    install: { state: "absent" },
    signIn: { state: "idle" },
  };
  if (!claude)
    return {
      engines: {
        opencode: {
          program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
          get: {
            by: "installer",
            command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash",
          },
          install: { state: "absent" },
          signIn: { state: "idle" },
        },
        pi: {
          program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
          get: {
            by: "installer",
            command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash",
          },
          install: { state: "absent" },
          signIn: { state: "idle" },
        },
        antigravity: {
          program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
          get: {
            by: "installer",
            command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash",
          },
          install: { state: "absent" },
          signIn: { state: "idle" },
        },
        claude: notDownloaded,
        codex: notDownloaded,
      },
      session: null,
    };
  const { install, signIn, ...session } = claude;
  return {
    engines: {
      opencode: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "absent" },
        signIn: { state: "idle" },
      },
      pi: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "absent" },
        signIn: { state: "idle" },
      },
      antigravity: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "absent" },
        signIn: { state: "idle" },
      },
      claude: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install,
        signIn,
      },
      codex: notDownloaded,
    },
    session: { engine: "claude", ...session },
  };
}

/** Where Claude stands, chosen. */
function step(claude: Chosen) {
  const view = agentView(claude);
  return stepOf(view.engines.claude, view.session);
}

test("each engine state is one step, in the order it is met", () => {
  // An engine not chosen has no conversation: it says where its setup is, or nothing.
  expect(stepOf(absent, null)).toEqual({ kind: "install" });
  expect(stepOf(ready, null)).toEqual({ kind: "stopped" });
  expect(step(absent)).toEqual({ kind: "install" });
  expect(step({ ...absent, install: { state: "installing", line: "Downloading" } })).toEqual({
    kind: "installing",
    line: "Downloading",
  });
  expect(step({ ...ready, connection: { state: "needsSignIn" } })).toEqual({ kind: "signIn" });
  expect(
    step({ ...ready, auth: { state: "signedOut" }, connection: { state: "stopped" } }),
  ).toEqual({ kind: "signIn" });
  // An unknown identity is never shown as signed out.
  expect(step({ ...ready, auth: { state: "unknown" }, connection: { state: "stopped" } })).toEqual({
    kind: "stopped",
  });
  expect(step({ ...ready, signIn: { state: "running", acceptsCode: true } })).toMatchObject({
    kind: "signingIn",
  });
  expect(
    step({ ...ready, connection: { state: "needsChoice", option: "model", saved: "haiku" } }),
  ).toEqual({ kind: "needsChoice", option: "model", saved: "haiku" });
  expect(step(ready)).toEqual({ kind: "ready" });
});

test("opening asks for the conversation; with no engine yet, it offers both", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  expect(agent.asked).toEqual([{ type: "open" }]);
  // Starting: a mark while it works.
  expect(statuses()).toHaveLength(1);
  await agent.view(null);
  await act(async () => button("Codex")?.click());
  expect(agent.asked.at(-1)).toEqual({ type: "choose", engine: "codex" });
});

test("an agent just chosen says no failure before its conversation is read, and its box appears once", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(null);
  expect(buttonWith("Claude")).not.toBeNull();
  // Chosen: the agent has its engine before its conversation hears of it.
  const { tell } = await agent.viewFirst({ ...ready, connection: { state: "connecting" } });
  const alerts = () =>
    shown(container.querySelectorAll('[role="alert"]')).map((a) => a.textContent);
  expect(alerts()).toEqual([]);
  expect(container.querySelector('[aria-label="Message Matter"]')).toBeNull();
  await tell();
  expect(alerts()).toEqual([]);
  expect(await prompt()).toBe("Connecting to Claude…");
});

test("a conversation waiting for how agents work offers the choice and takes no message", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { connection: { state: "needsAccess" } });
  expect(await blocked()).toBe(true);
  await act(async () => button("Asks before each change")?.click());
  expect(agent.asked.at(-1)).toEqual({ type: "set-access", access: "asks" });
});

test("first run: install, then sign in, with the sign-in page and a pasted code", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(absent);
  expect(await blocked()).toBe(true);
  await act(async () => button("Install Claude")?.click());
  expect(agent.asked.at(-1)).toEqual({ type: "install", engine: "claude" });
  await agent.view(absent, { install: { state: "installing" } });
  expect(
    container.querySelector('[aria-label="Installing Claude with its own installer"]'),
  ).not.toBeNull();
  await agent.view(ready, { connection: { state: "needsSignIn" } });
  await act(async () => button("Sign in to Claude")?.click());
  expect(agent.asked.at(-1)).toEqual({ type: "sign-in", engine: "claude" });
  await agent.view(ready, {
    signIn: {
      state: "running",
      url: "https://claude.com/sign-in",
      acceptsCode: true,
    },
  });
  expect(button("Open sign-in page")).not.toBeNull();
  const code = container.querySelector<HTMLInputElement>(
    'input[aria-label="Code from the sign-in page"]',
  );
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(code, " abc ");
    code?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Send code")?.click());
  expect(agent.asked.at(-1)).toEqual({ type: "sign-in-code", engine: "claude", code: "abc" });
});

test("a sign-in code shows as sent until main answers, and one main can't take says why under the field, which keeps it", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, {
    signIn: { state: "running", url: "https://claude.com/sign-in", acceptsCode: true },
  });
  const code = () =>
    container.querySelector<HTMLInputElement>('input[aria-label="Code from the sign-in page"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(code(), "abc");
    code()?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const alerts = () => [...container.querySelectorAll('[role="alert"]')].map((a) => a.textContent);
  agent.main.refusing = true;
  await click(button("Send code"));
  expect(code()?.value).toBe("abc");
  expect(alerts()).toContain("Matter's agent isn't running");
  agent.main.refusing = false;
  // Main takes the code only when the test says: until then the field holds what was sent.
  const request = agent.bridge.request;
  let take = () => {};
  agent.bridge.request = (sent) =>
    new Promise((resolve) => {
      take = () => void request(sent).then(resolve);
    });
  await click(button("Send code"));
  expect(code()?.readOnly).toBe(true);
  await act(async () => take());
  expect(agent.asked.at(-1)).toEqual({ type: "sign-in-code", engine: "claude", code: "abc" });
  expect(code()?.value).toBe("");
  expect(code()?.readOnly).toBe(false);
  expect(alerts()).not.toContain("Matter's agent isn't running");
});

test("a message shows at once and the box clears, before main has taken it", async () => {
  const agent = fakeBridge();
  // Main takes the message only when the test says.
  let take: () => void = () => {};
  agent.conversation.answer = () =>
    new Promise((resolve) => {
      take = () => resolve({ ok: true });
    });
  await show(agent.bridge);
  await agent.view(ready);
  await type("Is that safe?");
  expect(onScreen()).toContain("Is that safe?");
  expect(await draft()).toBe("");
  await act(async () => take());
  expect(await draft()).toBe("");
});

test("what Stop gave back of the person's goes into the box as it opens, whole: in the order sent, ahead of what was typed, with its quotes, files and gluons, once main grants each", async () => {
  const agent = fakeBridge();
  const quote = { kind: "text" as const, title: "Claude: lockfile pins", text: "lockfile pins" };
  const gluon = (id: string, title: string): GluonRef => ({
    quark: { id: "notes", installation: "inst-n", title: "Notes" },
    kind: "note",
    id,
    title,
  });
  const spec = gluon("n-1", "The spec");
  const plan = gluon("n-2", "The plan");
  // A path comes back as its chip; no box holds a link again: it can't come back.
  const path = { kind: "file" as const, path: "/work/notes.md", title: "notes.md" };
  const gone = { kind: "link" as const, url: "https://example.com/issue", title: "the issue" };
  const copy: Attachment = {
    id: "7c6b1d1e-0000-4000-8000-000000000009",
    name: "shot.png",
    kind: "image",
    type: "image/png",
    size: 3,
  };
  const message = (id: string, text: string, more: Partial<Entry> = {}) =>
    ({
      kind: "user",
      id,
      at: Number(id.slice(1)),
      text,
      delivery: { state: "returning" },
      ...more,
    }) as Entry;
  const records = [
    // Gone back before: it never comes back.
    message("u0", "an old one", { delivery: { state: "dropped" } }),
    message("u2", "then the tests", {
      attachments: [copy],
      context: [path, gone],
      gluons: [plan],
    }),
    message("u1", "use pnpm", { context: [quote], gluons: [spec, plan] }),
    message("u3", "What's on today?", {
      schedule: { id: "s-1", occurrence: "s-1@1" },
      delivery: { state: "queued", position: [1] },
    }),
    message("u4", "another box has this"),
  ];
  const asked: string[] = [];
  // Main answers the first box to ask with the message whole; another box took u4.
  agent.bridge.takeBack = async (_owner, id) => {
    asked.push(id);
    const found = records.find((entry) => entry.id === id);
    if (id === "u4" || found?.kind !== "user")
      return { ok: false, problem: { code: "MESSAGE_NOT_RETURNING", message: "Taken" } };
    const { text, context, attachments, gluons } = found;
    return {
      ok: true,
      message: {
        text,
        ...(context ? { context } : {}),
        ...(attachments ? { attachments } : {}),
        ...(gluons ? { gluons } : {}),
      },
    };
  };
  intoDraft(HERE, { kind: "matter" }, "and the docs");
  await show(agent.bridge);
  await agent.view(ready);
  // Stop gave them back while no box was open: this one opens after.
  await agent.push({ type: "entries", entries: records, reset: true });
  // Typed into no box this page holds: they wait for the box they were typed into first.
  await act(async () => vi.advanceTimersByTime(OTHER_BOX_WAIT_MS));
  await vi.waitFor(async () =>
    expect(await draft()).toBe("use pnpm\n\nthen the tests\n\nand the docs"),
  );
  expect(asked).toEqual(["u1", "u2", "u4"]);
  // Each once, in the order sent: u1's quote and gluons, then u2's file and path.
  const chips = shown(container.querySelectorAll('button[aria-label^="Remove"]')).map((chip) =>
    chip.getAttribute("aria-label"),
  );
  expect(chips).toEqual([
    "Remove quote",
    "Remove The spec",
    "Remove The plan",
    "Remove shot.png",
    "Remove notes.md",
  ]);
  expect(onScreen()).toContain("the issue");
});

test("Edit puts one of the person's messages into the draft whole, ahead of what is typed, and leaves it as it is", async () => {
  const agent = fakeBridge();
  const quote = { kind: "text" as const, title: "Claude: lockfile pins", text: "lockfile pins" };
  const copy: Attachment = {
    id: "7c6b1d1e-0000-4000-8000-000000000009",
    name: "shot.png",
    kind: "image",
    type: "image/png",
    size: 3,
  };
  const message: Extract<Entry, { kind: "user" }> = {
    kind: "user",
    id: "u1",
    at: 1,
    text: "use pnpm",
    context: [quote],
    attachments: [copy],
    delivery: { state: "accepted", turn: "t1", steered: true },
  };
  // Main copies the message whole, by its ID: it keeps the record.
  const copied: string[] = [];
  agent.bridge.copyBack = async (_owner, id) => {
    copied.push(id);
    return {
      ok: true,
      message: { text: message.text, context: [quote], attachments: [copy] },
    };
  };
  await show(agent.bridge);
  await agent.view(ready);
  await agent.push({
    type: "entries",
    entries: [message, { kind: "turn", id: "t1", at: 2, engine: "claude", outcome: "cancelled" }],
    reset: true,
  });
  await write("and the docs");
  await click(button("Edit"));
  expect(copied).toEqual(["u1"]);
  await vi.waitFor(async () => expect(await draft()).toBe("use pnpm\n\nand the docs"));
  expect(
    shown(container.querySelectorAll('button[aria-label^="Remove"]')).map((chip) =>
      chip.getAttribute("aria-label"),
    ),
  ).toEqual(["Remove shot.png", "Remove quote"]);
  // The message itself is still there.
  expect(container.querySelector(".conversation-transcript")?.textContent).toContain("use pnpm");
});

test("what a quark's window hands a conversation goes into its draft after what it carries, its words untouched, and all of it or none", async () => {
  const agent = fakeBridge();
  const shot: Attachment = {
    id: "7c6b1d1e-0000-4000-8000-00000000000a",
    name: "button.png",
    kind: "image",
    type: "image/png",
    size: 3,
  };
  await show(agent.bridge);
  await agent.view(ready);
  await write("make this blue");
  handIntoDraft(
    HERE,
    { kind: "matter" },
    [{ kind: "text", title: "Note 1 · localhost:5173", text: "button.primary: make it blue" }],
    [shot],
  );
  await vi.waitFor(() =>
    expect(
      shown(container.querySelectorAll('button[aria-label^="Remove"]')).map((chip) =>
        chip.getAttribute("aria-label"),
      ),
    ).toEqual(["Remove quote", "Remove button.png"]),
  );
  expect(await draft()).toBe("make this blue");
  expect(onScreen()).toContain("button.primary: make it blue");
  // Past what one message carries, nothing of it goes in.
  const many = Array.from({ length: 50 }, (_, n) => ({
    kind: "text" as const,
    title: `Note ${n + 2}`,
    text: `note ${n + 2}`,
  }));
  expect(() => handIntoDraft(HERE, { kind: "matter" }, many, [])).toThrow(
    expect.objectContaining({ code: "DRAFT_FULL" }),
  );
  expect(onScreen()).not.toContain("note 2");
  expect(await draft()).toBe("make this blue");
});

test("what Stop gave back that main grants another box stays out of this one", async () => {
  const agent = fakeBridge();
  agent.bridge.takeBack = async () => ({
    ok: false,
    problem: { code: "MESSAGE_NOT_RETURNING", message: "Taken" },
  });
  await show(agent.bridge);
  await agent.view(ready);
  const back = {
    kind: "user",
    id: "u1",
    at: 1,
    text: "use pnpm",
    delivery: { state: "returning" },
  } as Entry;
  await agent.push({ type: "entries", entries: [back], reset: false });
  await act(async () => {});
  expect(await draft()).toBe("");
});

test("what is typed while a message goes stays in the input, and a second Enter meanwhile sends nothing", async () => {
  const agent = fakeBridge();
  // Main takes the message only when the test says.
  let take: () => void = () => {};
  agent.conversation.answer = () =>
    new Promise((resolve) => {
      take = () => resolve({ ok: true });
    });
  await show(agent.bridge);
  await agent.view(ready);
  await type("hello");
  await press("Enter");
  expect(agent.window.filter((request) => request.op === "send")).toHaveLength(1);
  await write("and more");
  await act(async () => take());
  expect(await draft()).toBe("and more");
});

test("a message on its way goes once, though the conversation was closed and opened again meanwhile", async () => {
  const agent = fakeBridge();
  // Main takes the message only when the test says.
  let take: () => void = () => {};
  agent.conversation.answer = () =>
    new Promise((resolve) => {
      take = () => resolve({ ok: true });
    });
  // The store outlives the conversation's window, as Matter's does.
  const store = agent.bridge;
  const open = () => act(async () => root.render(<Windowed agent={store} />));
  const sends = () => agent.window.filter((request) => request.op === "send");
  await open();
  await agent.view(ready);
  await type("delete the old builds");
  await act(async () => root.render(null));
  await open();
  // Still on its way: it shows, the box is empty, and Enter sends nothing more.
  expect(onScreen()).toContain("delete the old builds");
  expect(await draft()).toBe("");
  await press("Enter");
  expect(sends()).toHaveLength(1);
  await act(async () => take());
  // Taken: the next message goes.
  await type("and the caches");
  expect(sends()).toHaveLength(2);
});

test("a draft and what goes with it stay while the conversation's window is closed", async () => {
  const agent = fakeBridge();
  const store = agent.bridge;
  const open = () => act(async () => root.render(<Windowed agent={store} />));
  await open();
  await agent.view(ready);
  await write("half a thought");
  const picker = container.querySelector<HTMLInputElement>('input[type="file"]');
  await act(async () => {
    Object.defineProperty(picker, "files", {
      configurable: true,
      value: [new File(["x"], "notes.md")],
    });
    picker?.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => {});
  await act(async () => root.render(null));
  await open();
  expect(await draft()).toBe("half a thought");
  expect(button("Remove notes.md")).not.toBeNull();
});

test("a ready engine takes a message on Enter, shows Stop while it runs, and draws the conversation", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready);
  await type("hello");
  expect(agent.window.at(-1)).toEqual({ op: "send", id: expect.any(String), text: "hello" });
  expect(await draft()).toBe("");
  await agent.view(ready, { running: true });
  await click(button("Stop"));
  expect(agent.window.at(-1)).toEqual({ op: "stop" });
  const entries: Entry[] = [
    { kind: "user", id: "u1", at: 1, text: "hello", delivery: { state: "unknown", turn: "t1" } },
    { kind: "agent", engine: "claude", id: "a1", at: 1, turn: "t1", text: "Hi **there**" },
    {
      kind: "tool",
      engine: "claude",
      id: "s:1",
      at: 1,
      turn: "t1",
      title: "Read file",
      status: "completed",
      output: "contents",
    },
    {
      kind: "turn",
      id: "t1",
      at: 1,
      engine: "claude",
      outcome: "failed",
      reason: turnFailure("claude", { cause: "overloaded" }),
    },
  ];
  await agent.push({ type: "entries", entries, reset: true });
  // What a person reads: their message, how far it got, the reply, the tool, why the turn ended.
  const shown = onScreen;
  // It may have run: Matter says so, and won't send it again.
  expect(shown()).toContain("May not have reached the agent. Not sent again.");
  expect(shown()).toContain("Hi there");
  expect(shown()).not.toContain("**");
  expect(shown()).toContain("Read file");
  expect(shown()).toContain(turnFailure("claude", { cause: "overloaded" }));
  // A tool call opens to what came back.
  expect(shown()).not.toContain("contents");
  await click(buttonWith("Read file"));
  expect(shown()).toContain("contents");
  // A later record of an entry replaces it in place.
  await agent.push({
    type: "entries",
    entries: [{ kind: "agent", engine: "claude", id: "a1", at: 1, turn: "t1", text: "Hi again" }],
    reset: false,
  });
  expect(shown()).toContain("Hi again");
  expect(shown()).not.toContain("Hi there");
});

test("a conversation with nothing in it, its engine ready, shows Matter's mark; once its engine needs setting up, that instead", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready);
  const log = () => container.querySelector('[role="log"]');
  const mark = () => log()?.querySelector('[data-size="large"]');
  expect(mark()).not.toBeNull();
  await agent.view(absent);
  expect(mark()).toBeNull();
  expect(button("Install Claude")).not.toBeNull();
});

test("a message the engine refused says why on itself, where no turn ends for it", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready);
  await agent.push({
    type: "entries",
    entries: [
      {
        kind: "user",
        id: "u1",
        at: 1,
        text: "hello",
        delivery: {
          state: "rejected",
          reason: "Codex didn't take this message",
        },
      },
    ],
    reset: true,
  });
  expect(onScreen()).toContain("Codex didn't take this message");
});

/** The person's message `n` and Claude's answer to it: two rows. */
const turn = (n: number, answer = `answer ${n}.`): Entry[] => [
  {
    kind: "user",
    id: `u${n}`,
    at: 1,
    text: `message ${n}.`,
    delivery: { state: "accepted", turn: `t${n}` },
  },
  { kind: "agent", id: `a${n}`, at: 1, turn: `t${n}`, text: answer, engine: "claude" },
];
/** The person's messages drawn, first to last. */
test("Escape closes only what is on top: a dialog that came up over an open menu, then the menu", async () => {
  const agent = fakeBridge();
  let ask = () => {};
  function Layered() {
    const store = useStore(agent.bridge);
    const [asked, setAsked] = useState(false);
    ask = () => setAsked(true);
    return (
      <>
        <Conversation agent={store} openExternal={() => {}} />
        {asked && (
          <ModalBackdrop onClose={() => setAsked(false)}>
            <ModalPanel width="narrow" aria-label="Asked">
              <button type="button">Allow</button>
            </ModalPanel>
          </ModalBackdrop>
        )}
      </>
    );
  }
  await act(async () => root.render(<Layered />));
  await agent.view(ready, {
    connection: { state: "needsChoice", option: "model", saved: "haiku" },
  });
  await click(picker());
  await act(async () => ask());
  const pressEscape = () =>
    act(async () => {
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
  const dialog = () => document.querySelector('[role="dialog"][aria-label="Asked"]');
  const menu = () => container.querySelector('[role="dialog"][aria-label="Agent and model"]');
  expect([dialog(), menu()].map(Boolean)).toEqual([true, true]);
  await pressEscape();
  expect([dialog(), menu()].map(Boolean)).toEqual([false, true]);
  await pressEscape();
  expect(menu()).toBeNull();
});

test("a transcript that can't be written says so, and what to do, and offers to try again", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready);
  // A message refused meanwhile is back in the box, behind the one alert.
  agent.main.refusing = true;
  await type("keep me");
  await agent.view(ready, {
    transcriptProblem: {
      code: "TRANSCRIPT_WRITE_FAILED",
      message: "The conversation couldn't be saved: ENOSPC",
      guidance: "Free some disk space, then try again.",
    },
  });
  const alerts = () => [...container.querySelectorAll('[role="alert"]')].map((a) => a.textContent);
  expect(alerts()).toHaveLength(1);
  expect(alerts()[0]).toContain("The conversation couldn't be saved: ENOSPC");
  expect(alerts()[0]).toContain("Free some disk space, then try again.");
  expect(await blocked()).toBe(true);
  expect(await draft()).toBe("keep me");
  agent.main.refusing = false;
  await act(async () => button("Try again")?.click());
  expect(agent.window.at(-1)).toEqual({ op: "retry" });
});

test("a message whose outcome is unknown shows with why, and Send again sends it, under the same ID", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready);
  const alert = () => container.querySelector('[role="alert"]');
  // Main never answered at all: it may have taken it.
  const answering = agent.conversation.answer;
  agent.conversation.answer = async () => {
    throw new Error("Error invoking remote method 'matter:agent'");
  };
  await type("keep me");
  expect(onScreen()).toContain("keep me");
  expect(await draft()).toBe("");
  expect(alert()).not.toBeNull();
  expect(button("Edit")).toBeNull();
  await click(button("Send again"));
  expect(alert()).not.toBeNull();
  agent.conversation.answer = answering;
  await click(button("Send again"));
  const sends = agent.window.filter((request) => request.op === "send");
  expect(sends).toHaveLength(3);
  expect(new Set(sends.map((send) => send.id)).size).toBe(1);
  expect(alert()).toBeNull();
});

test("a message Matter refused goes straight back into the box, with why over it", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready);
  agent.main.refusing = true;
  await type("keep me");
  expect(await draft()).toBe("keep me");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Matter's agent isn't running",
  );
  expect(button("Edit")).toBeNull();
  expect(button("Try again")).toBeNull();
});

test("a message that may have gone stays with why through a stop, and a stopped agent says why and starts again", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready);
  const answering = agent.conversation.answer;
  agent.conversation.answer = async () => {
    throw new Error("Error invoking remote method 'matter:agent'");
  };
  await type("keep me");
  agent.conversation.answer = answering;
  await agent.push({ type: "ended" });
  expect(container.textContent).toContain("Matter's agent stopped");
  // Why it couldn't start, when it said so in the person's words; never its code or report.
  await agent.push({
    type: "ended",
    problem: {
      code: "TRANSCRIPT_CORRUPT",
      message: "This conversation can't be read",
      agentGuidance: "Line 1 of its transcript.jsonl isn't JSON.",
      report: "SyntaxError: Unexpected token",
    },
  });
  expect(container.textContent).toContain("This conversation can't be read");
  expect(container.textContent).not.toMatch(/TRANSCRIPT_CORRUPT|transcript\.jsonl|SyntaxError/);
  await click(button("Start again"));
  expect(agent.asked.at(-1)).toEqual({ type: "open" });
  // Back: the conversation shows again, the message with it.
  await agent.view(ready);
  expect(onScreen()).toContain("keep me");
  expect(button("Send again")).not.toBeNull();
});

function heldRequests() {
  const answers: ConfirmationResolution[] = [];
  let held: ConfirmationRequest[] = [];
  let hear: ((requests: ConfirmationRequest[]) => void) | undefined;
  const confirmations: DesktopBridge["confirmations"] = {
    snapshot: async () => held,
    subscribe: (listener: (requests: ConfirmationRequest[]) => void) => {
      hear = listener;
      return () => {};
    },
    resolve: async (answer: ConfirmationResolution) => {
      answers.push(answer);
      return { ok: true };
    },
  };
  const agent = fakeBridge();
  return {
    answers,
    show: async (requests: ConfirmationRequest[]) => {
      held = requests;
      await act(async () => hear?.(requests));
      await show(agent.bridge, confirmations);
      await agent.view(ready);
    },
  };
}

/** Matter's conversation resting on Claude, whose first use stands at `firstUse`. */
const resting = (firstUse: NonNullable<EngineView["firstUse"]> | undefined): AgentView => {
  const view = agentView({ ...ready, connection: { state: "stopped" }, options: [] });
  const { claude } = view.engines;
  if (!claude) throw new Error("No Claude");
  return { ...view, engines: { ...view.engines, claude: { ...claude, firstUse } } };
};

test("opened on an engine that needs its first use, the conversation readies it as a new box does, says so meanwhile, then connects", async () => {
  const agent = fakeBridge();
  const reads: [string, boolean][] = [];
  let finish = () => {};
  agent.bridge.options = (engine, read) => {
    reads.push([engine, read?.chosen === true]);
    return new Promise((resolve) => {
      finish = () => resolve({ ok: true, options: { options: [] } });
    });
  };
  await show(agent.bridge);
  await agent.push({ type: "view", view: resting({ state: "needed" }) });
  // Its read is the person's use, as a box open on it reads it.
  expect(reads).toEqual([["claude", true]]);
  await agent.push({
    type: "view",
    view: resting({ state: "downloading", doing: "Downloading Claude's SDK" }),
  });
  expect(onScreen()).toContain("Getting Claude ready");
  expect(onScreen()).not.toContain("gets ready when you send");
  expect(agent.asked).toEqual([{ type: "open" }]);
  // Ready, it connects, and its choices are the engine's own.
  await act(async () => finish());
  await agent.push({ type: "view", view: resting(undefined) });
  expect(agent.asked).toEqual([{ type: "open" }, { type: "open" }]);
  // Ready, nothing readies it again.
  expect(reads.filter(([, chosen]) => chosen)).toHaveLength(1);
});

test("opened while another surface downloads its engine, the conversation is opened again once the engine is ready", async () => {
  const agent = fakeBridge();
  const reads: boolean[] = [];
  agent.bridge.options = async (_engine, read) => {
    reads.push(read?.chosen === true);
    return { ok: true, options: { options: [] } };
  };
  await show(agent.bridge);
  // A new conversation's box started the download before this window opened.
  await agent.push({
    type: "view",
    view: resting({ state: "downloading", doing: "Downloading Claude's SDK" }),
  });
  expect(onScreen()).toContain("Getting Claude ready");
  expect(reads).not.toContain(true);
  expect(agent.asked).toEqual([{ type: "open" }]);
  await agent.push({ type: "view", view: resting(undefined) });
  expect(agent.asked).toEqual([{ type: "open" }, { type: "open" }]);
  // Ready already, a view that changes nothing of it opens nothing more.
  await agent.push({ type: "view", view: resting(undefined) });
  expect(agent.asked).toEqual([{ type: "open" }, { type: "open" }]);
});

/** The field a label names, as a person finds it. */
const fieldLabelled = (scope: Element | undefined, text: string) => {
  const label = [...(scope?.querySelectorAll("label") ?? [])].find(
    (each) => each.textContent === text,
  );
  const field = label?.control;
  if (!(field instanceof HTMLInputElement)) throw new Error(`No field labelled ${text}`);
  return field;
};
const typeIn = (field: HTMLInputElement | HTMLTextAreaElement, text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
/** A quark's agent, whose requests draw in its own conversation, not Matter's. */
const ADA: RequestCaller = {
  kind: "quark-agent",
  quark: "Projects",
  name: "Ada",
  conversation: { kind: "quark", installation: "projects", key: "ada", record: "1".repeat(32) },
};

test("a quark's secret Matter's agent asked for shows in its conversation, and the answer goes to main", async () => {
  const card = secretCard(
    { key: "token", title: "GitHub token", description: "From your settings." },
    "token",
  );
  const asked = (id: string, caller: RequestCaller): ConfirmationRequest => ({
    ...card,
    id,
    requester: { id: "code-host", installation: "code-host", title: "Code host" },
    caller,
    askedAt: Date.now(),
  });
  const held = heldRequests();
  await held.show([
    asked("mine", { kind: "matter-agent" }),
    asked("a quark agent's", ADA),
    asked("an outside agent's", { kind: "outside" }),
  ]);
  // Only the one its own agent asked for draws here: the others wait on the waiting card.
  const shownCards = container.querySelectorAll('[aria-label="Waiting for your answer"]');
  expect(shownCards).toHaveLength(1);
  const shownCard = shownCards[0];
  expect(shownCard?.textContent).toContain("Code host");
  expect(shownCard?.textContent).toContain("From your settings.");
  const field = fieldLabelled(shownCard, "GitHub token");
  expect(field.type).toBe("password");
  // Show lets the person check what they typed, and hides it again.
  const show = button("Show");
  await click(show);
  expect(field.type).toBe("text");
  expect(show?.getAttribute("aria-pressed")).toBe("true");
  await click(show);
  expect(field.type).toBe("password");
  await armed();
  expect(button(card.confirmLabel)?.disabled).toBe(true);
  await typeIn(field, "ghp_typed");
  await click(button(card.confirmLabel));
  expect(held.answers).toEqual([{ id: "mine", decision: "confirmed", inputValue: "ghp_typed" }]);
  // Main takes it out of what waits, whichever card answered: it leaves here too.
  await held.show([]);
  expect(container.querySelector('[aria-label="Waiting for your answer"]')).toBeNull();
});

test("a schedule Matter's agent asked for shows in its conversation as Matter's card does, and the answer goes to main", async () => {
  const text = "Ask me what I'm working on today";
  const repeat = { kind: "hours", every: 3 } as const;
  const card = scheduleCard("add", { text, repeat }, { format: "system", locale: "en-GB" });
  const held = heldRequests();
  await held.show([
    {
      ...card,
      id: "mine",
      requester: MATTER_REQUESTER,
      caller: { kind: "matter-agent" },
      askedAt: Date.now(),
    },
    { ...card, id: "Ada's", requester: MATTER_REQUESTER, caller: ADA, askedAt: Date.now() },
  ]);
  const shownCards = container.querySelectorAll('[aria-label="Waiting for your answer"]');
  expect(shownCards).toHaveLength(1);
  const shown = shownCards[0]?.textContent ?? "";
  for (const fact of [
    "Matter's agent",
    "Matter sends this to the agent as your message.",
    repeatText(repeat, { format: "system", locale: "en-GB" }),
    text,
  ])
    expect(shown).toContain(fact);
  // It stays where it was asked: nothing puts it away for later.
  expect(button("Later")).toBeNull();
  await armed();
  await click(button("Add"));
  expect(held.answers).toEqual([{ id: "mine", decision: "confirmed" }]);
});

test("an answer that doesn't reach the agent gives the options back and says so; Enter never allows a deletion", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, {
    running: true,
    approvals: [
      {
        id: "a1",
        askedAt: Date.now(),
        title: "Delete build",
        toolKind: "delete",
        options: [
          { id: "yes", name: "Allow once", kind: "allow_once" },
          { id: "no", name: "Decline", kind: "reject_once" },
        ],
      },
    ],
  });
  agent.main.refusing = true;
  await armed();
  await click(button("Decline"));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "The answer didn't reach the agent.",
  );
  expect(button("Decline")?.disabled).toBe(false);
  const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  button("Allow")?.dispatchEvent(enter);
  expect(enter.defaultPrevented).toBe(true);
  expect(agent.acts).toEqual([]);
  agent.main.refusing = false;
  await click(button("Decline"));
  expect(agent.acts).toEqual([
    { owner: { kind: "matter" }, act: { op: "answer", approval: "a1", option: "no" } },
  ]);
});

test("an approval the engine wants no stray key to allow offers declining first, and Enter never allows it", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, {
    running: true,
    approvals: [
      {
        id: "a1",
        askedAt: Date.now(),
        title: "git push --force",
        toolKind: "execute",
        options: [
          { id: "yes", name: "Allow once", kind: "allow_once" },
          { id: "no", name: "Decline", kind: "reject_once" },
        ],
        defaultToNo: true,
      },
    ],
  });
  await armed();
  const answers = [...container.querySelectorAll("button")]
    .map((option) => option.textContent)
    .filter((name) => name === "Allow" || name === "Decline");
  expect(answers).toEqual(["Decline", "Allow"]);
  const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  button("Allow")?.dispatchEvent(enter);
  expect(enter.defaultPrevented).toBe(true);
});

test("a side question's panel offers model and the like, but no schedules, allowed actions, permissions or engine switch; the conversation beside it keeps them", async () => {
  const agent = fakeBridge();
  const side = { kind: "side" as const, side: "1".repeat(32) };
  agent.bridge.side = {
    open: async () => ({ ok: true, conversation: side }),
    close: async () => ({ ok: true }),
  };
  // Main answers the side question at its own address.
  const read = agent.bridge.conversation.snapshot;
  agent.bridge.conversation.snapshot = async (to) => {
    const answered = await read(to);
    return answered.ok && to.kind === "side" ? { ...answered, address: side } : answered;
  };
  function WithAccess({ bridge }: { bridge: AgentBridge }) {
    return (
      <ConversationHostContext.Provider value={conversationHost({ allowed: true })}>
        <Conversation agent={useStore(bridge)} openExternal={() => {}} />
      </ConversationHostContext.Provider>
    );
  }
  await act(async () => root.render(<WithAccess bridge={agent.bridge} />));
  await agent.view(ready, {
    mode: {
      current: "default",
      values: [
        { value: "default", name: "Ask" },
        { value: "bypassPermissions", name: "Full access" },
      ],
    },
  });
  await agent.push({ type: "entries", entries: [...turn(1)], reset: true });
  await agent.push({
    type: "entries",
    entries: [{ kind: "turn", id: "t1", at: 2, outcome: "completed" } as Entry],
    reset: false,
  });
  await click(shown(container.querySelectorAll('button[aria-label^="More for"]')).at(-1) ?? null);
  await click(
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
      item.textContent?.startsWith("Side question"),
    ) ?? null,
  );
  const panel = container.querySelector('aside[aria-label="Side question"]');
  if (!panel) throw new Error("No side question");
  const named = (scope: Element, name: string) =>
    shown(scope.querySelectorAll("button")).find(
      (item) => item.getAttribute("aria-label") === name || item.textContent === name,
    );
  await vi.waitFor(() => expect(named(panel, "Agent and model")).toBeDefined());
  expect(named(panel, "Allowed actions")).toBeUndefined();
  await click(named(panel, "Agent and model") ?? null);
  const groups = (scope: Element) =>
    [...scope.querySelectorAll('[role="dialog"] [role="radiogroup"]')].map((group) =>
      group.getAttribute("aria-label"),
    );
  // Its models alone: no agent to move to, no permissions, no Plan.
  expect(groups(panel)).toEqual(["Model"]);
  expect(named(panel, "Permissions")).toBeUndefined();
  await click(named(panel, "Agent and model") ?? null);
  // The conversation it was asked from keeps them all, and its + menu offers a schedule.
  const main = [...container.querySelectorAll("section")].find(
    (each) => !panel.contains(each) && each.querySelector('button[aria-label="Allowed actions"]'),
  );
  if (!main) throw new Error("No conversation beside the side question");
  await click(named(main, "Agent and model") ?? null);
  expect(groups(main)).toEqual(["Agent", "Model"]);
  expect(named(main, "Permissions")).toBeDefined();
  await click(named(main, "Add to the message") ?? null);
  expect(
    [...main.querySelectorAll('[role="menu"] [role="menuitem"]')].map((item) => item.textContent),
  ).toContain("Schedule…");
});

test("gluons added from the + menu go with the message, and stay when it is refused", async () => {
  const agent = fakeBridge();
  const board = {
    quark: { id: "board", installation: "board-install", title: "Board" },
    kind: "report",
    id: "r-1",
    title: "Weekly report",
  };
  const store = agent.bridge;
  await act(async () =>
    root.render(
      <GluonHostContext.Provider value={gluonHost([board])}>
        <Conversation agent={store} openExternal={() => {}} />
      </GluonHostContext.Provider>,
    ),
  );
  await agent.view(ready);
  await input();
  await click(button("Add to the message"));
  const menu = container.querySelector('[role="menu"][aria-label="Add to the message"]');
  const fromQuark = [...(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])].find(
    (item) => item.textContent?.startsWith("Add from a quark"),
  );
  // The + menu: what each does, one line each, and Matter's own conversation can be scheduled.
  expect(
    [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])].map((item) => item.textContent),
  ).toEqual(["Attach file", "Add from a quark", "Schedule…"]);
  await click(fromQuark ?? null);
  // The picker's first look asks as it opens.
  await act(async () => vi.advanceTimersByTime(0));
  await click(
    [...container.querySelectorAll('[role="option"]')].find((item) =>
      item.textContent?.includes("Weekly report"),
    ) ?? null,
  );
  expect(button("Remove Weekly report")).not.toBeNull();
  agent.main.refusing = true;
  await click(button("Send"));
  expect(agent.window.at(-1)).toEqual({
    op: "send",
    id: expect.any(String),
    text: "",
    gluons: [board],
  });
  // Refused, it comes back to the box whole, with why.
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(button("Remove Weekly report")).not.toBeNull();
});

test("Matter's own conversation offers a side question on a finished answer, but never a fork, even where its engine could cut", async () => {
  const agent = fakeBridge();
  const forked: unknown[] = [];
  agent.bridge.fork = async (owner) => {
    forked.push(owner);
    return { ok: false, problem: { message: "No forks here" } };
  };
  await show(agent.bridge);
  await agent.view(ready);
  await agent.push({ type: "entries", entries: [...turn(1)], reset: true });
  await agent.push({
    type: "entries",
    entries: [
      {
        kind: "turn",
        id: "t1",
        at: 2,
        outcome: "completed",
        checkpoint: { engine: "claude", session: "c-1", at: "m-1" },
      } as Entry,
    ],
    reset: false,
  });
  await click(shown(container.querySelectorAll('button[aria-label^="More for"]')).at(-1) ?? null);
  expect(
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
      (item) => item.textContent,
    ),
  ).toEqual(["Side questionAsk about this without adding to the chat"]);
  expect(forked).toEqual([]);
});

test("an end heard before the agent's first view remains visible when that stale read answers", async () => {
  const agent = fakeBridge();
  let answer!: (view: AgentView | null) => void;
  agent.bridge.view = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  await show(agent.bridge);
  await agent.push({ type: "ended", problem: { message: "Engine stopped before startup" } });
  await act(async () =>
    answer({
      engines: { claude: ready, codex: absent, opencode: absent, pi: absent, antigravity: absent },
      session: null,
    }),
  );
  expect(
    container.querySelector('section[aria-label="Matter\'s agent stopped"]')?.textContent,
  ).toContain("Engine stopped before startup");
  expect(button("Start again")).not.toBeNull();
});

test("the picker lets go of a switch a later pick replaced: it no longer says the switch is on its way", async () => {
  const agent = fakeBridge();
  agent.conversation.answer = async (request) =>
    request.op === "switch-engine" ? { ok: true, picked: "superseded" } : { ok: true };
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  await click(await inPicker("Agent", "Codex"));
  await click(
    [...container.querySelectorAll<HTMLButtonElement>(".conversation-picker-other button")].find(
      (item) => item.textContent === "Use Codex",
    ) ?? null,
  );
  expect(agent.window.at(-1)).toEqual({ op: "switch-engine", engine: "codex" });
  // The agent's word: still on Claude, no change on its way.
  await agent.view(ready, { running: true });
  expect(container.querySelector('[role="status"][aria-label="Agent change"]')).toBeNull();
  expect((await inPicker("Agent", "Claude"))?.getAttribute("aria-checked")).toBe("true");
});

test("a switch an older computer answers with a bare success is read as it meant then, applied: the picker says nothing is on its way", async () => {
  const agent = fakeBridge();
  agent.conversation.answer = async () => ({ ok: true });
  await show(agent.bridge);
  await agent.view(ready, { running: false });
  await click(await inPicker("Agent", "Codex"));
  const use = [
    ...container.querySelectorAll<HTMLButtonElement>(".conversation-picker-other button"),
  ].find((item) => item.textContent === "Use Codex");
  if (use) await click(use);
  expect(agent.window.at(-1)).toEqual({ op: "switch-engine", engine: "codex" });
  await agent.view(ready, { running: false });
  expect(container.querySelector('[role="status"][aria-label="Agent change"]')).toBeNull();
});
