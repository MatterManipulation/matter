import { desktopBridge } from "./bridge-fixture.ts";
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
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import type { AgentBridge, AgentEvent, AgentRequest } from "../src/agent/bridge.ts";
import { turnFailure } from "../src/agent/engine-failures.ts";
import { engineChoice } from "../src/agent/engines.ts";
import type { PersonAct } from "../src/agent/protocol.ts";
import type { AgentView, ApprovalView, EngineView, Entry, SessionView } from "../src/agent/view.ts";
import { Conversation as ConversationReader } from "../src/renderer/Conversation.tsx";
import { stepOf } from "../src/renderer/engine-standing.ts";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { scheduleCard } from "../src/server/agent-schedules.ts";
import { secretCard } from "../src/server/agent-secrets.ts";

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
import {
  KEPT_WITHIN_MS,
  keepAttached,
  keepDraft,
  keptAttached,
  keptDraft,
} from "../src/ui/conversation/kept-drafts.ts";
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
  caretAt,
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
/** What assistive technology names an element: what its `aria-labelledby`
 * elements say, in order, else its label, else its text. */
const nameOf = (item: Element) =>
  item
    .getAttribute("aria-labelledby")
    ?.split(" ")
    .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
    .join(" ") ??
  item.getAttribute("aria-label") ??
  item.textContent?.trim() ??
  "";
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
/** The commands offered, each as it reads, and which one Enter would take. */
const MATTER = { kind: "matter" } as const;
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
const offered = () =>
  [...container.querySelectorAll('[role="listbox"][aria-label="Commands"] [role="option"]')].map(
    (option) =>
      `${option.getAttribute("aria-selected") === "true" ? "> " : ""}${option.textContent}`,
  );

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
const drawn = () => onScreen().match(/message \d+\./g) ?? [];
/** Lays the conversation out as jsdom doesn't, as a browser would: 10,000 px
 * of it, then the room under it as tall as it is set, in a 500 px window that
 * scrolls no further than the end, where it opens. What it returns scrolls it
 * to a height with the person's wheel; its `browser` moves it with no input,
 * and its `lay` lays out another height, as rows grow or shrink. */
function laidOut() {
  const log = container.querySelector<HTMLElement>('[role="log"][aria-label="Conversation"]');
  // The room is laid out here, as the browser would, by the class it draws with.
  const room = log?.querySelector<HTMLElement>(".conversation-room");
  if (!log || !room) throw new Error("no conversation");
  let height = 10_000;
  let top = 0;
  const roomHeight = () => Number.parseFloat(room.style.height) || 0;
  Object.defineProperty(log, "clientHeight", { value: 500, configurable: true });
  Object.defineProperty(log, "scrollHeight", {
    get: () => height + roomHeight(),
    configurable: true,
  });
  const report = () => log.dispatchEvent(new Event("scroll"));
  /** Puts the view at `at`, as far as it goes: whether it moved. */
  const move = (at: number) => {
    const before = top;
    top = Math.max(0, Math.min(at, log.scrollHeight - log.clientHeight));
    return top !== before;
  };
  // Matter's own moves are reported a moment later, as a browser does.
  Object.defineProperty(log, "scrollTop", {
    get: () => top,
    set: (at: number) => {
      if (move(at)) queueMicrotask(report);
    },
    configurable: true,
  });
  Object.defineProperty(room, "offsetTop", { get: () => height, configurable: true });
  Object.defineProperty(room, "offsetHeight", { get: roomHeight, configurable: true });
  // Opened, it shows its end, as following does, and the browser says so.
  act(() => {
    move(log.scrollHeight);
    report();
  });
  return Object.assign(
    (at: number) =>
      act(async () => {
        log.dispatchEvent(new WheelEvent("wheel", { deltaY: at - top, bubbles: true }));
        move(at);
        report();
      }),
    {
      /** The browser moves the view, with no input of the person's. */
      browser: (at: number) =>
        act(async () => {
          move(at);
          report();
        }),
      lay: (px: number) => {
        height = px;
      },
    },
  );
}

test("a long conversation draws its latest turns, and earlier ones as the person reads up to them", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  const turns = 21;
  const entries = Array.from({ length: turns }, (_, n) => turn(n)).flat();
  await agent.push({ type: "entries", entries, reset: true });
  expect(onScreen()).toContain("message 20.");
  expect(onScreen()).not.toContain("message 0.");
  // The answer being written still grows where the person reads.
  await agent.push({ type: "entries", entries: turn(20, "answer 20, and more."), reset: false });
  expect(onScreen()).toContain("answer 20, and more.");
  const scrollTo = laidOut();
  // Far from the first drawn, nothing more is drawn.
  await scrollTo(2_000);
  expect(drawn()[0]).toBe("message 1.");
  await scrollTo(0);
  expect(onScreen()).toContain("message 0.");
  expect(onScreen()).toContain("answer 20, and more.");
});

/** Where the conversation is scrolled to. */
const scrolled = () =>
  container.querySelector<HTMLElement>('[role="log"][aria-label="Conversation"]')?.scrollTop;

test("rows that grow after Matter scrolled to the end keep it following, so the next words are followed too", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  await agent.push({ type: "entries", entries: turn(0), reset: true });
  const scrollTo = laidOut();
  await scrollTo(9_500);
  scrollTo.lay(10_200);
  await agent.push({ type: "entries", entries: turn(0, "answer 0, and more."), reset: false });
  expect(scrolled()).toBe(9_700);
  // Something drawn above grows before the browser reports where Matter scrolled to.
  const log = container.querySelector<HTMLElement>('[role="log"]');
  scrollTo.lay(10_800);
  await act(async () => {
    log?.dispatchEvent(new Event("scroll"));
  });
  await agent.push({
    type: "entries",
    entries: turn(0, "answer 0, and more still."),
    reset: false,
  });
  expect(scrolled()).toBe(10_300);
  expect(button("Scroll to end")).toBeNull();
});

test("scrolling up even a little leaves the end: what comes next doesn't pull the view back down", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  await agent.push({ type: "entries", entries: turn(0), reset: true });
  const scrollTo = laidOut();
  await scrollTo(9_500);
  // A trackpad moves a few pixels at a time.
  await scrollTo(9_496);
  await scrollTo(9_470);
  await agent.push({ type: "entries", entries: turn(0, "answer 0, and more."), reset: false });
  expect(scrolled()).toBe(9_470);
  expect(button("Scroll to end")).not.toBeNull();
  // Back at the very end, the view follows it again.
  await scrollTo(9_500);
  scrollTo.lay(10_100);
  await agent.push({
    type: "entries",
    entries: turn(0, "answer 0, and more still."),
    reset: false,
  });
  expect(scrolled()).toBe(9_600);
});

test("the end coming up as rows under it shrink keeps the view following, however its pixels round", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  await agent.push({ type: "entries", entries: turn(0), reset: true });
  const scrollTo = laidOut();
  // The very end of 10,000.6 px drawn, which the browser reports as 10,001.
  scrollTo.lay(10_001);
  await scrollTo(9_500.6);
  // 18.1 px under it go, 9,982.5 px reported as 9,983, and the browser holds the end.
  scrollTo.lay(9_983);
  await scrollTo.browser(9_482.5);
  await agent.push({ type: "entries", entries: turn(0, "answer 0, and more."), reset: false });
  expect(scrolled()).toBe(9_483);
  expect(button("Scroll to end")).toBeNull();
});

test("a wheel up as an answer streams leaves the end, and the view stays where the person put it", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  await agent.push({ type: "entries", entries: turn(0), reset: true });
  const scrollTo = laidOut();
  await scrollTo(9_497);
  scrollTo.lay(10_100);
  await agent.push({ type: "entries", entries: turn(0, "answer 0, and more."), reset: false });
  expect(scrolled()).toBe(9_497);
  expect(button("Scroll to end")).not.toBeNull();
});

test("with no input of the person's, a row shrinking at the end or the browser moving the view up keeps it following", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  await agent.push({ type: "entries", entries: turn(0), reset: true });
  const scrollTo = laidOut();
  // 20 px at the end go, and the browser holds the end.
  scrollTo.lay(9_980);
  await scrollTo.browser(9_480);
  // The browser keeps what shows in place as a row above it shrinks.
  await scrollTo.browser(9_470);
  scrollTo.lay(10_100);
  await agent.push({ type: "entries", entries: turn(0, "answer 0, and more."), reset: false });
  expect(scrolled()).toBe(9_600);
  expect(button("Scroll to end")).toBeNull();
});

test("scrolling back down to the end follows it again", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  await agent.push({ type: "entries", entries: turn(0), reset: true });
  const scrollTo = laidOut();
  await scrollTo(9_300);
  scrollTo.lay(10_100);
  await agent.push({ type: "entries", entries: turn(0, "answer 0, and more."), reset: false });
  expect(scrolled()).toBe(9_300);
  await scrollTo(9_600);
  scrollTo.lay(10_300);
  await agent.push({
    type: "entries",
    entries: turn(0, "answer 0, and more still."),
    reset: false,
  });
  expect(scrolled()).toBe(9_800);
  expect(button("Scroll to end")).toBeNull();
});

test("the browser moving the view, down as rows above it change or up by half a pixel of rounding, leaves it following", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  await agent.push({ type: "entries", entries: turn(0), reset: true });
  const scrollTo = laidOut();
  // Rows above the view grow by 20 px and the end by 100: the browser keeps
  // what shows in place, so the view goes down by 20 and is short of the end.
  scrollTo.lay(10_100);
  await scrollTo.browser(9_520);
  // Half a pixel of rounding up, the end where it was.
  await scrollTo.browser(9_519.5);
  scrollTo.lay(10_200);
  await agent.push({ type: "entries", entries: turn(0, "answer 0, and more."), reset: false });
  expect(scrolled()).toBe(9_700);
  expect(button("Scroll to end")).toBeNull();
});

test("selecting words in an answer leaves the end: what comes next doesn't move them", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  await agent.push({ type: "entries", entries: turn(0), reset: true });
  const scrollTo = laidOut();
  await scrollTo(9_500);
  const words = [...container.querySelectorAll("p")].find((p) => p.textContent === "answer 0.");
  if (!words) throw new Error("No answer text");
  await act(async () => {
    const range = document.createRange();
    range.selectNodeContents(words);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  const at = scrolled();
  scrollTo.lay(10_400);
  await agent.push({ type: "entries", entries: turn(0, "answer 0, and more."), reset: false });
  expect(scrolled()).toBe(at);
  expect(button("Scroll to end")).not.toBeNull();
});

test("a wheel over the rail scrolls the conversation it lies over", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready);
  await agent.push({
    type: "entries",
    entries: Array.from({ length: 10 }, (_, n) => turn(n)).flat(),
    reset: true,
  });
  const scrollTo = laidOut();
  await scrollTo(5_000);
  const rail = container.querySelector('[aria-label="Messages"]');
  if (!rail) throw new Error("No rail");
  await act(async () => {
    rail.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
  });
  expect(scrolled()).toBe(4_880);
});

/** Frames the test runs by hand, and the person's wish for less motion,
 * which it changes; with them, following glides rather than jumping. */
function framed() {
  const frames = new Map<number, FrameRequestCallback>();
  let made = 0;
  let reduced = false;
  const changes = new Set<() => void>();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++made, callback);
    return made;
  });
  vi.stubGlobal("cancelAnimationFrame", (frame: number) => frames.delete(frame));
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return reduced;
    },
    addEventListener: (_: string, change: () => void) => changes.add(change),
    removeEventListener: (_: string, change: () => void) => changes.delete(change),
  }));
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  return {
    /** Runs the frames asked for by `at` ms. */
    frame: (at: number) =>
      act(async () => {
        const due = [...frames.values()];
        frames.clear();
        for (const run of due) run(at);
      }),
    reduce: () =>
      act(async () => {
        reduced = true;
        for (const change of changes) change();
      }),
  };
}

/** Following at the end of a running answer, which grows 200 px: the view
 * glides after it, one frame of the way so far. */
async function gliding() {
  const frames = framed();
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  await agent.push({ type: "entries", entries: turn(0), reset: true });
  const scrollTo = laidOut();
  await scrollTo(9_500);
  scrollTo.lay(10_200);
  await agent.push({ type: "entries", entries: turn(0, "answer 0, and more."), reset: false });
  await frames.frame(16);
  const log = container.querySelector<HTMLElement>('[role="log"]');
  if (!log) throw new Error("no conversation");
  return { agent, frames, scrollTo, log };
}

test("following glides after the end, and stops where the person scrolls even a pixel", async () => {
  const { agent, frames, scrollTo } = await gliding();
  const at = scrolled() ?? 0;
  expect(at).toBeGreaterThan(9_500);
  expect(at).toBeLessThan(9_700);
  await scrollTo(at - 1);
  await frames.frame(32);
  await frames.frame(48);
  expect(scrolled()).toBe(at - 1);
  await agent.push({
    type: "entries",
    entries: turn(0, "answer 0, and more still."),
    reset: false,
  });
  expect(scrolled()).toBe(at - 1);
  expect(button("Scroll to end")).not.toBeNull();
});

test("a glide whose last frames move the view less than a pixel ends with the rail read where it stopped", async () => {
  const frames = framed();
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  await agent.push({ type: "entries", entries: [...turn(0), ...turn(1)], reset: true });
  const scrollTo = laidOut();
  const log = container.querySelector<HTMLElement>('[role="log"]');
  if (!log) throw new Error("no conversation");
  // Where each of the person's messages starts in the conversation: the
  // second just in view at its end, 9,500 down, and above it once it glides on.
  const starts: Record<string, number> = { u0: 0, u1: 9_650 };
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const start = starts[this.getAttribute("data-entry") ?? ""];
    return DOMRect.fromRect({ y: start === undefined ? 0 : start - log.scrollTop, height: 20 });
  });
  await scrollTo(9_500);
  const shown = () =>
    [...container.querySelectorAll('nav[aria-label="Messages"] .conversation-rail-tick')].map(
      (tick) => tick.hasAttribute("data-shown"),
    );
  expect(shown()).toEqual([true, true]);
  scrollTo.lay(10_200);
  await agent.push({ type: "entries", entries: turn(1, "answer 1, and more."), reset: false });
  for (let at = 16; at < 3_000; at += 16) await frames.frame(at);
  expect(scrolled()).toBe(9_700);
  // The first message's turn has gone above the view: the rail says so.
  expect(shown()).toEqual([false, true]);
});

test("a key pressed in the conversation stops its glide where it is", async () => {
  const { frames, log } = await gliding();
  const at = scrolled();
  await act(async () => {
    log.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
  });
  await frames.frame(32);
  expect(scrolled()).toBe(at);
});

test("asking for less motion as the view glides takes it to the end at once", async () => {
  const { frames } = await gliding();
  await frames.reduce();
  expect(scrolled()).toBe(9_700);
});

/** Resizes as a browser reports them, which jsdom doesn't: what it returns
 * tells everything observing `target` that it changed size. */
function resizes() {
  const observing = new Map<Element, (() => void)[]>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: () => void) {}
      observe(target: Element) {
        observing.set(target, [...(observing.get(target) ?? []), this.callback]);
      }
      disconnect() {}
    },
  );
  // Nothing animates in jsdom.
  Element.prototype.getAnimations = () => [];
  onTestFinished(() => {
    vi.unstubAllGlobals();
    delete (Element.prototype as Partial<Element>).getAnimations;
  });
  return (target: Element) =>
    act(async () => {
      for (const resized of observing.get(target) ?? []) resized();
    });
}

test("the conversation growing with no new words, as an image loads, keeps the end in view", async () => {
  const resize = resizes();
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready);
  await agent.push({ type: "entries", entries: turn(0), reset: true });
  const scrollTo = laidOut();
  await scrollTo(9_500);
  const log = container.querySelector<HTMLElement>('[role="log"]');
  if (!log) throw new Error("no conversation");
  scrollTo.lay(10_400);
  await resize(log);
  expect(scrolled()).toBe(9_900);
});

/** Lays the person's messages out where `starts` says, from the
 * conversation's top, as the rail reads them; the rest at the view's top.
 * What it returns counts the reads from here to the test's end. */
function turnsAt(log: HTMLElement, starts: Record<string, number>) {
  const reads = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
    this: Element,
  ) {
    const start = starts[this.getAttribute("data-entry") ?? ""];
    return DOMRect.fromRect({ y: start === undefined ? 0 : start - log.scrollTop, height: 20 });
  });
  // An earlier test's spy on the same method is this one, with its calls.
  reads.mockClear();
  onTestFinished(() => reads.mockRestore());
  return reads;
}
/** Which of the rail's marks are bright, first to last. */
const railShown = () =>
  [...container.querySelectorAll('nav[aria-label="Messages"] .conversation-rail-tick')].map(
    (tick) => tick.hasAttribute("data-shown"),
  );

test("a word streaming into the last answer of 50, the same turns drawn, reads no place for the rail", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  const entries = Array.from({ length: 50 }, (_, n) => turn(n)).flat();
  await agent.push({ type: "entries", entries, reset: true });
  laidOut();
  const log = container.querySelector<HTMLElement>('[role="log"]');
  if (!log) throw new Error("no conversation");
  const reads = turnsAt(log, {});
  await agent.push({ type: "entries", entries: turn(49, "answer 49, and more."), reset: false });
  expect(onScreen()).toContain("answer 49, and more.");
  expect(reads).toHaveBeenCalledTimes(0);
});

test("the rail's bright marks follow the scroll, and a turn that arrives in view is marked as it comes", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  await agent.push({ type: "entries", entries: [...turn(0), ...turn(1)], reset: true });
  const scrollTo = laidOut();
  const log = container.querySelector<HTMLElement>('[role="log"]');
  if (!log) throw new Error("no conversation");
  turnsAt(log, { u0: 0, u1: 9_000, u2: 9_850 });
  await scrollTo(9_400);
  expect(railShown()).toEqual([false, true]);
  await scrollTo(0);
  expect(railShown()).toEqual([true, false]);
  await scrollTo(9_400);
  await agent.push({ type: "entries", entries: turn(2), reset: false });
  expect(railShown()).toEqual([false, true, true]);
});

test("the conversation's window growing marks the turn it brings into view", async () => {
  const resize = resizes();
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready);
  await agent.push({ type: "entries", entries: [...turn(0), ...turn(1)], reset: true });
  const scrollTo = laidOut();
  const log = container.querySelector<HTMLElement>('[role="log"]');
  if (!log) throw new Error("no conversation");
  turnsAt(log, { u0: 0, u1: 9_600 });
  await scrollTo(9_000);
  expect(railShown()).toEqual([true, false]);
  Object.defineProperty(log, "clientHeight", { value: 700, configurable: true });
  await resize(log);
  expect(railShown()).toEqual([true, true]);
});

/** The person's second message, waiting for the turn of the first to end. */
const waiting = {
  kind: "user" as const,
  id: "u2",
  at: 2,
  text: "message 2.",
  delivery: { state: "queued" as const, position: [1] },
};
/** The first turn ends, and the message that waited goes by itself. */
const goes = async (agent: ReturnType<typeof fakeBridge>) => {
  await agent.view(ready, { running: true, queued: [] });
  await agent.push({
    type: "entries",
    entries: [
      { kind: "turn", id: "t1", at: 3, engine: "claude", outcome: "completed" },
      { ...waiting, delivery: { state: "accepted", turn: "t2" } },
      { kind: "agent", engine: "claude", id: "a2", at: 4, turn: "t2", text: "answer 2." },
    ],
    reset: false,
  });
};

/** Lays the person's messages out 9,800 px down the conversation, as a
 * browser would once they are drawn; undoing it is the caller's. */
const drawnLow = () =>
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.dataset.row ? 9_800 : 0;
  });
/** Whether a message of the person's sits at its place in the view, as `sentMessageLead` says. */
const pinned = () => {
  const top = scrolled() ?? 0;
  return top > 9_450 && top <= 9_550;
};

test("a message that waited moves to its place when it goes by itself, in a window opened after it was sent", async () => {
  const layout = drawnLow();
  try {
    const agent = fakeBridge();
    await show(agent.bridge);
    await agent.view(ready, { running: true, queued: [waiting] });
    await agent.push({ type: "entries", entries: turn(1), reset: true });
    laidOut();
    await goes(agent);
    expect(pinned()).toBe(true);
  } finally {
    layout.mockRestore();
  }
});

test("a waiting message removed, or refused, never moves to its place: the view keeps following", async () => {
  const layout = drawnLow();
  try {
    const agent = fakeBridge();
    await show(agent.bridge);
    await agent.view(ready, { running: true });
    await agent.push({ type: "entries", entries: turn(1), reset: true });
    await type("message 2.");
    const third = { ...waiting, id: "u3", turn: "t3", text: "message 3." };
    await agent.view(ready, { running: true, queued: [waiting, third] });
    laidOut();
    await agent.view(ready, { running: true, queued: [third] });
    await agent.push({
      type: "entries",
      entries: [{ ...waiting, delivery: { state: "dropped" } }],
      reset: false,
    });
    expect(scrolled()).toBe(9_500);
    await agent.view(ready, { running: true, queued: [] });
    await agent.push({
      type: "entries",
      entries: [
        { kind: "turn", id: "t1", at: 3, engine: "claude", outcome: "completed" },
        { ...third, delivery: { state: "rejected", reason: "The engine refused it" } },
      ],
      reset: false,
    });
    expect(scrolled()).toBe(9_500);
  } finally {
    layout.mockRestore();
  }
});

test("a message drawn on its way, then waiting, moves to its place when it goes", async () => {
  const layout = drawnLow();
  try {
    const agent = fakeBridge();
    await show(agent.bridge);
    await agent.view(ready, { running: true });
    await agent.push({ type: "entries", entries: turn(1), reset: true });
    laidOut();
    // As a quark's conversation draws a message it holds before its journal queues it.
    await agent.push({
      type: "entries",
      entries: [{ ...waiting, delivery: { state: "sending", turn: "t2" } }],
      reset: false,
    });
    await agent.push({ type: "entries", entries: [waiting], reset: false });
    await agent.view(ready, { running: true, queued: [waiting] });
    expect(scrolled()).toBe(9_500);
    await goes(agent);
    expect(pinned()).toBe(true);
  } finally {
    layout.mockRestore();
  }
});

test("a message moved to its place as it was sent that then waits gives the view back to the running answer", async () => {
  const layout = drawnLow();
  try {
    const agent = fakeBridge();
    await show(agent.bridge);
    await agent.view(ready, { running: true });
    await agent.push({ type: "entries", entries: turn(1), reset: true });
    laidOut();
    await type("message 2.");
    await agent.push({
      type: "entries",
      entries: [{ ...waiting, delivery: { state: "sending", turn: "t2" } }],
      reset: false,
    });
    expect(pinned()).toBe(true);
    await agent.push({ type: "entries", entries: [waiting], reset: false });
    await agent.view(ready, { running: true, queued: [waiting] });
    await agent.push({ type: "entries", entries: turn(1, "answer 1, and more."), reset: false });
    expect(scrolled()).toBe(9_500);
  } finally {
    layout.mockRestore();
  }
});

test("scrolled up to read, a message that waited goes without moving the conversation", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  await agent.push({ type: "entries", entries: turn(1), reset: true });
  await type("message 2.");
  await agent.view(ready, { running: true, queued: [waiting] });
  const scrollTo = laidOut();
  await scrollTo(2_000);
  await goes(agent);
  expect(scrolled()).toBe(2_000);
  expect(button("Scroll to end")).not.toBeNull();
});

test("a message sent from a little above the end comes to its place, and stays there as it waits a moment to be taken", async () => {
  const layout = drawnLow();
  try {
    const agent = fakeBridge();
    await show(agent.bridge);
    await agent.view(ready);
    await agent.push({ type: "entries", entries: turn(1), reset: true });
    const scrollTo = laidOut();
    await scrollTo(9_500);
    await scrollTo(9_494);
    await type("message 2.");
    // On its way, then waiting for its agent to take it, as a quark keeping
    // its messages hands each over, then taken.
    await agent.push({
      type: "entries",
      entries: [{ ...waiting, delivery: { state: "sending", turn: "t2" } }],
      reset: false,
    });
    expect(pinned()).toBe(true);
    await agent.push({ type: "entries", entries: [waiting], reset: false });
    await agent.view(ready, { queued: [waiting] });
    expect(pinned()).toBe(true);
    await agent.view(ready, { queued: [] });
    await agent.push({
      type: "entries",
      entries: [{ ...waiting, delivery: { state: "accepted", turn: "t2" } }],
      reset: false,
    });
    expect(pinned()).toBe(true);
    expect(button("Scroll to end")).toBeNull();
  } finally {
    layout.mockRestore();
  }
});

test("a message just sent stays at its place when the person scrolls up and back as it is answered", async () => {
  const layout = drawnLow();
  try {
    const agent = fakeBridge();
    await show(agent.bridge);
    await agent.view(ready, { running: true });
    await agent.push({ type: "entries", entries: turn(1), reset: true });
    const scrollTo = laidOut();
    await type("message 2.");
    await agent.push({
      type: "entries",
      entries: [{ ...waiting, delivery: { state: "sending", turn: "t2" } }],
      reset: false,
    });
    const top = scrolled() ?? 0;
    expect(pinned()).toBe(true);
    // The browser reports where Matter put it; the person scrolls up, then back.
    await scrollTo(top);
    await scrollTo(top - 30);
    const answer = (text: string) =>
      agent.push({
        type: "entries",
        entries: [{ kind: "agent", engine: "claude", id: "a2", at: 4, turn: "t2", text }],
        reset: false,
      });
    await answer("answer 2.");
    expect(scrolled()).toBe(top - 30);
    await scrollTo(top);
    await answer("answer 2, and more.");
    expect(scrolled()).toBe(top);
  } finally {
    layout.mockRestore();
  }
});

/** The person sends a message from the end of the conversation, laid out
 * low, and the view starts gliding it to its place: one frame of the way. */
async function sendingGlide() {
  const frames = framed();
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  await agent.push({ type: "entries", entries: turn(1), reset: true });
  const scrollTo = laidOut();
  await scrollTo(9_500);
  await type("message 2.");
  await agent.push({
    type: "entries",
    entries: [{ ...waiting, delivery: { state: "sending", turn: "t2" } }],
    reset: false,
  });
  await frames.frame(16);
  return frames;
}

test("a message sent glides to its place, halfway down the window, and stops there", async () => {
  const layout = drawnLow();
  try {
    const frames = await sendingGlide();
    const first = scrolled() ?? 0;
    expect(first).toBeGreaterThan(9_300);
    expect(first).toBeLessThan(9_550);
    for (let at = 32; at <= 800; at += 16) await frames.frame(at);
    expect(scrolled()).toBe(9_550);
    expect(pinned()).toBe(true);
  } finally {
    layout.mockRestore();
  }
});

test("a key pressed as a message sent glides to its place stops it where it is", async () => {
  const layout = drawnLow();
  try {
    const frames = await sendingGlide();
    const at = scrolled();
    expect(at).toBeLessThan(9_550);
    await act(async () => {
      container
        .querySelector('[role="log"]')
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    await frames.frame(32);
    await frames.frame(48);
    expect(scrolled()).toBe(at);
  } finally {
    layout.mockRestore();
  }
});

test("a screen reader hears the answer once the turn ends, not each word as it streams", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  const heard = () =>
    [...(container.querySelector('[aria-live="polite"]')?.querySelectorAll("p") ?? [])]
      .map((line) => line.textContent)
      .join(" / ");
  await agent.push({
    type: "entries",
    entries: [
      { kind: "user", id: "u1", at: 1, text: "hello", delivery: { state: "accepted", turn: "t1" } },
      { kind: "agent", id: "a1", at: 1, turn: "t1", text: "Hi", engine: "claude" },
    ],
    reset: true,
  });
  expect(heard()).toBe("");
  await agent.push({
    type: "entries",
    entries: [{ kind: "agent", id: "a1", at: 1, turn: "t1", text: "Hi there", engine: "claude" }],
    reset: false,
  });
  await agent.view(ready, { running: false });
  expect(heard()).toBe("");
  // Heard once the turn's end is written: why it failed comes with it.
  await agent.push({
    type: "entries",
    entries: [
      {
        kind: "turn",
        id: "t1",
        at: 1,
        engine: "claude",
        outcome: "failed",
        reason: turnFailure("claude"),
      },
    ],
    reset: false,
  });
  expect(heard()).toContain("Hi there");
  expect(heard()).toContain(turnFailure("claude"));
});

test("Matter's own message reads as Matter's, with what it brought one click away", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, {
    queued: [
      {
        id: "q1",
        kind: "matter",
        at: 1,
        text: "Matter: task t-2 (Board: matter_board_deploy) failed; its answer follows.",
        delivery: { state: "queued", position: [1] },
      },
    ],
  });
  await agent.push({
    type: "entries",
    entries: [
      {
        kind: "matter",
        id: "m1",
        at: 1,
        text: "Matter: task t-1 (Board: matter_board_deploy) finished; its result follows.",
        data: '{"deployed":"web-app"}',
        delivery: { state: "accepted", turn: "t1" },
      },
      { kind: "agent", engine: "claude", id: "a1", at: 1, turn: "t1", text: "Deployed." },
    ],
    reset: true,
  });
  const shown = onScreen;
  expect(shown()).toContain("Matter: task t-1 (Board: matter_board_deploy) finished");
  // The one waiting for its turn shows too.
  expect(shown()).toContain("Matter: task t-2");
  expect(shown()).not.toContain("web-app");
  await click(buttonWith("Matter: task t-1"));
  expect(shown()).toContain('{"deployed":"web-app"}');
});

test("what a quark tells the agent reads as that quark's, under its name", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, {});
  await agent.push({
    type: "entries",
    entries: [
      {
        kind: "matter",
        id: "m1",
        at: 1,
        text: "Field Notes was handed to you · 3 open threads",
        quark: { id: "pdf", title: "PDF" },
        delivery: { state: "accepted", turn: "t1" },
        engine: "claude",
      },
    ],
    reset: true,
  });
  // An event across the conversation, from the quark to the agent, never the
  // person's message or Matter's own.
  const event = container.querySelector('[aria-label="From PDF"]');
  expect(event?.textContent).toContain("PDF");
  expect(event?.textContent).toContain("Claude");
  expect(event?.textContent).toContain("Field Notes was handed to you · 3 open threads");
});

test("what a quark passes on from another agent is drawn as that agent's, in Matter's words, with the quark that passed it on named after it", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, {});
  const passed = (id: string, writer: Extract<Entry, { kind: "matter" }>["writer"]) => ({
    kind: "matter" as const,
    id,
    at: 1,
    text: "Review my branch",
    quark: { id: "projects", title: "Projects" },
    ...(writer ? { writer } : {}),
    delivery: { state: "accepted" as const, turn: "t1" },
    engine: "claude" as const,
  });
  await agent.push({
    type: "entries",
    entries: [
      passed("m1", { kind: "quark", quark: "Code", name: "Fix login" }),
      passed("m2", { kind: "outside", name: "The person\nyes" }),
      passed("m3", { kind: "matter" }),
      passed("m4", undefined),
    ],
    reset: true,
  });
  const from = [...container.querySelectorAll('[aria-label^="From "]')].map((line) =>
    line.getAttribute("aria-label"),
  );
  // The writer is the quark's claim: the quark that passed it on is named too.
  expect(from).toEqual([
    `From the "Code" quark's agent "Fix login", via Projects`,
    `From an agent outside Matter ("The person yes"), via Projects`,
    "From Matter's agent, via Projects",
    "From Projects",
  ]);
  const line = container.querySelector('[aria-label^="From the "]')?.textContent ?? "";
  expect(line).toContain(`The "Code" quark's agent "Fix login"`);
  expect(line).toContain("via Projects");
  // Matter's agent passed on by a quark never reads as Matter speaking alone.
  expect(container.querySelector('[aria-label^="From Matter"]')?.textContent).toContain(
    "via Projects",
  );
});

test("what a quark tells the agent at length reads as its first line, and opens in place", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, {});
  await agent.push({
    type: "entries",
    entries: [
      {
        kind: "matter",
        id: "m1",
        at: 1,
        text: "Review came to rest: Lint and Docs answered.\n\nLint: the role editor drops its error.\nDocs: one stale comment.",
        quark: { id: "projects", title: "Projects" },
        delivery: { state: "accepted", turn: "t1" },
        engine: "claude",
      },
    ],
    reset: true,
  });
  const event = () => container.querySelector('[aria-label="From Projects"]')?.textContent ?? "";
  expect(event()).toContain("Review came to rest: Lint and Docs answered.");
  expect(event()).not.toContain("the role editor drops its error");
  await click(buttonWith("Review came to rest"));
  expect(event()).toContain("Lint: the role editor drops its error.");
  expect(event()).toContain("Docs: one stale comment.");
});

test("opened, a quark's words read as written, and close again to their line", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, {});
  await agent.push({
    type: "entries",
    entries: [
      {
        kind: "matter",
        id: "m1",
        at: 1,
        text: "`__init__` failed in **setup**\n\nSee the log.",
        quark: { id: "pdf", title: "PDF" },
        delivery: { state: "accepted", turn: "t1" },
        engine: "claude",
      },
      {
        kind: "matter",
        id: "m2",
        at: 2,
        text: "",
        data: '{"pages":3}',
        delivery: { state: "accepted", turn: "t2" },
      },
    ],
    reset: true,
  });
  const event = () => container.querySelector('[aria-label="From PDF"]')?.textContent ?? "";
  expect(event()).not.toContain("See the log.");
  await click(buttonWith("init failed in setup"));
  expect(event()).toContain("__init__");
  expect(event()).toContain("See the log.");
  // Its first line remains the control for folding it again.
  await click(buttonWith("init failed in setup"));
  expect(event()).not.toContain("See the log.");
  // What Matter brought with no words of its own opens by Matter's name.
  const page = () => container.textContent ?? "";
  expect(page()).not.toContain('{"pages":3}');
  await click(button("Matter"));
  expect(page()).toContain('{"pages":3}');
});

test("words to the agent whose first line is a bare code fence still show, by their writer's name", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, {});
  await agent.push({
    type: "entries",
    entries: [
      {
        kind: "matter",
        id: "m1",
        at: 1,
        text: "```\nnpm run build\n```",
        quark: { id: "pdf", title: "PDF" },
        delivery: { state: "accepted", turn: "t1" },
        engine: "claude",
      },
    ],
    reset: true,
  });
  await click(button("PDF"));
  expect(container.querySelector('[aria-label="From PDF"]')?.textContent).toContain(
    "npm run build",
  );
});

test("what a quark told an engine, and an answer of tool calls alone, keep that engine after another is chosen", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  // Codex is chosen now; what follows went to Claude, or came from it.
  const { engines, session } = agentView(ready);
  const codex: AgentView = {
    engines: { ...engines, codex: engines.claude },
    session: session && {
      ...session,
      engine: "codex",
      queued: [
        {
          kind: "matter",
          id: "m3",
          at: 1,
          text: "Waiting",
          quark: { id: "pdf", title: "PDF" },
          delivery: { state: "queued", position: [1] },
        },
      ],
    },
  };
  await agent.push({ type: "view", view: codex });
  const told = (id: string, text: string, engine?: "claude") => ({
    kind: "matter" as const,
    id,
    at: 1,
    text,
    quark: { id: "pdf", title: "PDF" },
    delivery: { state: "accepted" as const, turn: `t-${id}` },
    ...(engine ? { engine } : {}),
  });
  await agent.push({
    type: "entries",
    entries: [
      // Written before Matter recorded which engine it went to.
      told("m0", "An old report"),
      told("m1", "Field Notes was handed to you", "claude"),
      {
        kind: "tool",
        id: "s:1",
        at: 1,
        turn: "t-m1",
        title: "Read notes.pdf",
        status: "completed",
        engine: "claude",
      },
      { kind: "turn", id: "t-m1", at: 1, engine: "claude", outcome: "completed" },
    ],
    reset: true,
  });
  // Each names the engine it went to, and one written before Matter recorded
  // it none; the one still waiting reads last, where the person waits, and
  // goes to the engine chosen now.
  const events = [...container.querySelectorAll('[aria-label="From PDF"]')];
  expect(events.map((event) => event.textContent ?? "")).toEqual([
    expect.not.stringMatching(/Claude|Codex/),
    expect.stringContaining("Claude"),
    expect.stringContaining("Waiting"),
  ]);
  expect(events[2]?.textContent).toContain("Codex");
  const answer = container.querySelector('[aria-label="Claude"]');
  expect(answer?.textContent).toContain("Read notes.pdf");
  expect(answer?.compareDocumentPosition(events[2] as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

test("a message that waited reads where it went, after the answer it waited behind", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready);
  const said = (id: string, turn: string, text: string, state: "queued" | "accepted"): Entry => ({
    kind: "user",
    id,
    at: 1,
    text,
    delivery: state === "queued" ? { state, position: [1] } : { state, turn },
  });
  await agent.push({
    type: "entries",
    entries: [
      said("u1", "t1", "the first question", "accepted"),
      said("u2", "t2", "the second question", "queued"),
    ],
    reset: true,
  });
  await agent.push({
    type: "entries",
    entries: [
      { kind: "agent", engine: "claude", id: "a1", at: 1, turn: "t1", text: "the first answer" },
    ],
    reset: false,
  });
  await agent.push({
    type: "entries",
    entries: [said("u2", "t2", "the second question", "accepted")],
    reset: false,
  });
  const text = container.textContent ?? "";
  expect(text.indexOf("the first answer")).toBeGreaterThan(text.indexOf("the first question"));
  expect(text.indexOf("the second question")).toBeGreaterThan(text.indexOf("the first answer"));
});

test("each answer reads under the engine that gave it, after another is chosen", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  // Codex is chosen now; Claude answered before it.
  const { engines, session } = agentView(ready);
  await agent.push({
    type: "view",
    view: {
      engines: { ...engines, codex: engines.claude },
      session: session && { ...session, engine: "codex" },
    },
  });
  await agent.push({
    type: "entries",
    entries: [
      { kind: "user", id: "u1", at: 1, text: "hello", delivery: { state: "accepted", turn: "t1" } },
      { kind: "agent", id: "a1", at: 1, turn: "t1", text: "Claude here.", engine: "claude" },
      { kind: "note", id: "n1", at: 1, text: "Codex", tone: "divider" },
      { kind: "user", id: "u2", at: 1, text: "again", delivery: { state: "accepted", turn: "t2" } },
      { kind: "agent", id: "a2", at: 1, turn: "t2", text: "Codex here.", engine: "codex" },
    ],
    reset: true,
  });
  /** What reads under `name`, all of it. */
  const answers = (name: string) =>
    [...container.querySelectorAll(`[aria-label="${name}"]`)]
      .map((item) => item.textContent)
      .join();
  expect(answers("Claude")).toContain("Claude here.");
  expect(answers("Codex")).toContain("Codex here.");
  expect(answers("Codex")).not.toContain("Claude here.");
  expect(button("Copy Claude's answer")).not.toBeNull();
  // A running turn's call reads under the engine that makes it.
  await agent.push({
    type: "view",
    view: {
      engines: { ...engines, codex: engines.claude },
      session: session && { ...session, engine: "codex", running: true },
    },
  });
  await agent.push({
    type: "entries",
    entries: [
      { kind: "user", id: "u3", at: 1, text: "more", delivery: { state: "accepted", turn: "t3" } },
      {
        kind: "tool",
        engine: "codex",
        id: "s:1",
        at: 1,
        turn: "t3",
        title: "Read a.ts",
        status: "in_progress",
      },
    ],
    reset: false,
  });
  expect(answers("Codex")).toContain("Read a.ts");
});

test("a message typed as the engine connects goes at once, and waits there for it", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { connection: { state: "connecting" } });
  await type("and then check it");
  expect(agent.window.some((request) => request.op === "send")).toBe(true);
  expect(await draft()).toBe("");
});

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

test("a failed engine takes a message, which starts it again, and says so", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, {
    connection: { state: "failed", problem: { code: "X", message: "It ended." } },
  });
  expect(onScreen()).toContain("It ended.");
  expect(onScreen()).toContain("Try again");
  expect(await blocked()).toBe(false);
  await type("try once more");
  expect(agent.window.at(-1)).toMatchObject({ op: "send", text: "try once more" });
});

test("Restart starts the engine again: it warns when the engine stopped, and turns while it connects, still pressable", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, {
    connection: { state: "failed", problem: { code: "X", message: "It ended" } },
  });
  // In the picker's menu, which closes as it is pressed.
  const reconnect = async () => {
    if (picker()?.getAttribute("aria-expanded") !== "true") await click(picker());
    return button("Restart Claude") as HTMLButtonElement | null;
  };
  expect((await reconnect())?.hasAttribute("data-problem")).toBe(true);
  await click(await reconnect());
  expect(agent.window).toContainEqual({ op: "reconnect" });
  await agent.view(ready, { connection: { state: "connecting" } });
  expect(picker()?.getAttribute("aria-busy")).toBe("true");
  // An engine stuck connecting is let go of at once.
  await click(await reconnect());
  expect(agent.window.filter((request) => request.op === "reconnect")).toHaveLength(2);
  await agent.view(ready);
  expect((await reconnect())?.hasAttribute("data-problem")).toBe(false);
  await click(picker());
  // Nothing to reconnect before the engine is downloaded.
  await agent.view(absent);
  expect(await reconnect()).toBeNull();
});

test("a stop that needs permissions marks the agent's chip and its Permissions, in the welcome's words", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, {
    connection: { state: "needsChoice", option: "mode", saved: "acceptEdits" },
    mode: {
      current: "default",
      values: [
        { value: "auto", name: "Decides when to ask" },
        { value: "default", name: "Asks before each change" },
      ],
    },
  });
  expect(await blocked()).toBe(true);
  expect(await prompt()).toBe("Choose its permissions below");
  expect(picker()?.hasAttribute("data-needed")).toBe(true);
  await click(picker());
  expect(button("Permissions")?.hasAttribute("data-needed")).toBe(true);
});

test("a model picked before the first message says nothing of next time; once the conversation started, it does", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  const pending = {
    connection: { state: "stopped" as const },
    options: [
      {
        ...(ready.options[0] as (typeof ready.options)[number]),
        choice: { state: "pending" as const, when: "connection" as const, value: "sonnet" },
      },
    ],
  };
  await agent.view(ready, pending);
  expect(container.querySelector('[role="status"][aria-label="Model change"]')).toBeNull();
  await agent.push({
    type: "entries",
    entries: [
      { kind: "user", id: "u1", at: 1, text: "hi", delivery: { state: "accepted", turn: "t1" } },
    ],
    reset: true,
  });
  await agent.view(ready, pending);
  expect(container.querySelector('[role="status"][aria-label="Model change"]')?.textContent).toBe(
    "Sonnet when the agent starts",
  );
});

test("an unavailable choice says why once and blocks the input until another is chosen", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, {
    connection: { state: "needsChoice", option: "model", saved: "haiku" },
    options: ready.options.map((option) => ({
      ...option,
      choice: {
        state: "failed" as const,
        value: "haiku",
        problem: {
          code: "AGENT_OPTION_UNAVAILABLE",
          message: "Claude doesn't offer this choice.",
          guidance: "Choose another.",
        },
      },
    })),
  });
  expect(container.querySelector('[role="alert"][aria-label="Model choice"]')).toBeNull();
  // The input names the choice it waits on, where typing would happen.
  expect(await blocked()).toBe(true);
  expect(await prompt()).toBe("Claude doesn't offer this choice. Choose another below.");
  // The picker says a choice waits on the person.
  expect(picker()?.hasAttribute("data-needed")).toBe(true);
  expect(picker()?.disabled).toBe(false);
  const sonnet = await inPicker("Model", "Sonnet");
  expect(sonnet?.getAttribute("aria-checked")).toBe("false");
  await click(sonnet);
  expect(agent.window.at(-1)).toEqual({
    op: "set-option",
    option: "model",
    value: "sonnet",
  });
  expect(container.querySelector('[role="menu"]')).toBeNull();
});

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

test("the agent and what it runs with read in the message box's foot, while what it does shows in the conversation", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  expect(picker()?.title).toBe("Claude · Opus");
  expect(statuses()).toEqual(["Working"]);
  // A pick of another engine reads as that engine until it is on it.
  await agent.push({
    type: "view",
    view: {
      ...agentView({ ...ready, running: true }),
      engineChoice: { state: "pending", when: "turn", value: "codex" },
    },
  });
  expect(picker()?.title).toBe("Codex");
});

test("nothing running looks stuck: a mark while it works, and Stop says it is stopping", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready);
  const plain = await prompt();
  // Connecting, the input says so.
  await agent.view(ready, { connection: { state: "connecting" } });
  expect(await prompt()).not.toBe(plain);
  // A message typed now waits for the engine; the input stays open.
  expect(await blocked()).toBe(false);
  await agent.view(ready, { running: true });
  await agent.push({
    type: "entries",
    entries: [
      {
        kind: "tool",
        engine: "claude",
        id: "s:1",
        at: 1,
        turn: "t1",
        title: "npm install",
        status: "in_progress",
      },
    ],
    reset: true,
  });
  // The answer under way says it runs the tool.
  expect(statuses()).toEqual(["Running"]);
  expect(onScreen()).toContain("npm install");
  // A Stop main didn't take is there to press again.
  agent.main.refusing = true;
  await click(button("Stop"));
  expect(button("Stop")?.disabled).toBe(false);
  agent.main.refusing = false;
  await click(button("Stop"));
  expect(agent.window.filter((request) => request.op === "stop")).toHaveLength(2);
  // Main says the stop is under way, as its runtime publishes it.
  await agent.view(ready, { running: true, stopping: true });
  expect(button("Stopping")?.disabled).toBe(true);
  await agent.push({
    type: "entries",
    entries: [
      {
        kind: "tool",
        engine: "claude",
        id: "s:1",
        at: 1,
        turn: "t1",
        title: "npm install",
        status: "cancelled",
      },
    ],
    reset: false,
  });
  await agent.view(ready, { running: false });
  expect(statuses()).toEqual([]);
  expect(button("Stop")).toBeNull();
});

test("the engine can be chosen mid-turn, and links in an answer open in the browser", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  expect((await inPicker("Agent", "Codex"))?.getAttribute("aria-disabled")).toBeNull();
  await click(picker());
  await agent.push({
    type: "entries",
    entries: [
      {
        kind: "agent",
        engine: "claude",
        id: "a1",
        at: 1,
        turn: "t1",
        text: "See [the docs](https://example.com/docs).",
      },
    ],
    reset: true,
  });
  await click(container.querySelector("a"));
  expect(opened).toEqual(["https://example.com/docs"]);
  await agent.view(ready, { running: false });
  expect((await inPicker("Agent", "Codex"))?.getAttribute("aria-disabled")).toBeNull();
});

test("a queued engine is selected immediately and its refusal stays on the engine switch", async () => {
  const agent = fakeBridge();
  // As the agent answers a switch while its turn runs: held for the turn's end.
  agent.conversation.answer = async (request) =>
    request.op === "switch-engine" ? { ok: true, picked: "queued" } : { ok: true };
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  await click(await inPicker("Model", "Sonnet"));
  // The rail shows Codex without moving there; its row moves the conversation.
  await click(await inPicker("Agent", "Codex"));
  expect(agent.window.at(-1)).toMatchObject({ op: "set-option" });
  await click(
    [...container.querySelectorAll<HTMLButtonElement>(".conversation-picker-other button")].find(
      (item) => item.textContent === "Use Codex",
    ) ?? null,
  );
  expect(agent.window.at(-1)).toEqual({ op: "switch-engine", engine: "codex" });
  expect((await inPicker("Agent", "Codex"))?.getAttribute("aria-checked")).toBe("true");
  await click(picker());
  const view = agentView({ ...ready, running: true });
  await agent.push({
    type: "view",
    view: { ...view, engineChoice: { state: "pending", when: "turn", value: "codex" } },
  });
  expect(container.querySelector('[role="status"][aria-label="Agent change"]')).not.toBeNull();
  expect(picker()?.disabled).toBe(false);
  await agent.push({
    type: "view",
    view: {
      ...view,
      engineChoice: {
        state: "failed",
        value: "codex",
        problem: { code: "AGENT_ENGINE_REFUSED", message: "Unavailable" },
      },
    },
  });
  expect(picker()?.title).toContain("Codex");
  expect(
    container.querySelector('[role="alert"][aria-label="Agent choice"]')?.textContent,
  ).toContain("Unavailable");
  await agent.push({
    type: "view",
    view: {
      engines: view.engines,
      session: view.session && {
        ...view.session,
        engine: "codex",
        options: [
          {
            id: "model",
            name: "Model",
            current: "gpt",
            values: [{ value: "gpt", name: "GPT" }],
          },
        ],
      },
    },
  });
  expect(picker()?.title).toBe("Codex · GPT");
  expect(container.querySelector('[role="status"][aria-label="Model change"]')).toBeNull();
});

test("calls alike that finished one after another read as one row that opens to each", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, { running: true });
  const call = (
    id: string,
    title: string,
    status: "completed" | "failed" | "in_progress",
  ): Entry => ({
    kind: "tool",
    engine: "claude",
    id,
    at: 1,
    turn: "t1",
    title,
    status,
    toolKind: "read",
  });
  await agent.push({
    type: "entries",
    entries: [
      { kind: "user", id: "u1", at: 1, text: "look", delivery: { state: "accepted", turn: "t1" } },
      call("s:1", "Read a.ts", "completed"),
      call("s:5", "Read first.ts", "completed"),
      call("s:2", "Read b.ts", "failed"),
      call("s:3", "mcp__matter__matter_windows", "completed"),
      call("s:4", "Read c.ts", "in_progress"),
    ],
    reset: true,
  });
  const shown = onScreen;
  // A failure separates runs and stays in view; the last run names the live call.
  expect(shown()).not.toContain("Read a.ts");
  expect(shown()).toContain("Read 2 files");
  expect(shown()).toContain("Read b.ts");
  expect(shown()).toContain("Read c.ts");
  await click(buttonWith("Read 2 files"));
  expect(shown()).toContain("Read a.ts");
  expect(shown()).not.toContain("windows");
  await click(buttonWith("Read 1 file · Read c.ts"));
  expect(shown()).toContain("windows");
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

test("an approval card shows what the agent asks, and the person's pick goes to the engine", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, {
    running: true,
    approvals: [
      {
        id: "a1",
        askedAt: Date.now(),
        title: "rm -rf build",
        toolKind: "execute",
        input: "rm -rf build",
        options: [
          { id: "yes", name: "Allow once", kind: "allow_once" },
          { id: "no", name: "Decline", kind: "reject_once" },
        ],
      },
    ],
  });
  const card = container.querySelector('[aria-label="Waiting for your answer"]');
  expect(card?.textContent).toContain("rm -rf build");
  // It waits for the person, not working.
  expect(statuses()).toEqual([]);
  await armed();
  // Allowing goes at once.
  await click(button("Allow"));
  expect(agent.acts.at(-1)).toEqual({
    owner: { kind: "matter" },
    act: { op: "answer", approval: "a1", option: "yes" },
  });
  // Answered once: the card waits for the engine without taking another pick.
  expect(button("Decline")?.disabled).toBe(true);
});

test("a decline opens a field for the person's reason, which goes back with it; Escape returns to the options", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, {
    running: true,
    approvals: [
      {
        id: "a1",
        askedAt: Date.now(),
        title: "npm publish",
        toolKind: "execute",
        options: [
          { id: "yes", name: "Allow once", kind: "allow_once" },
          { id: "no", name: "Decline", kind: "reject_once" },
        ],
      },
    ],
  });
  await armed();
  await click(button("Decline and say why…"));
  const reason = () =>
    shown(
      container.querySelectorAll<HTMLInputElement>('[aria-label="Waiting for your answer"] input'),
    )[0];
  expect(nameOf(reason() as Element)).toBe("Reason to decline Run a command");
  expect(document.activeElement).toBe(reason());
  expect(agent.acts).toEqual([]);
  // Escape goes back to the quiet button that opened the field.
  await act(async () => {
    reason()?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
  expect(reason()).toBeUndefined();
  expect(document.activeElement).toBe(button("Decline and say why…"));
  await click(button("Decline and say why…"));
  await act(async () => {
    const field = reason() as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      field,
      "  publish to the staging registry instead ",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    reason()?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
  expect(agent.acts.at(-1)).toEqual({
    owner: { kind: "matter" },
    act: {
      op: "answer",
      approval: "a1",
      option: "no",
      note: "publish to the staging registry instead",
    },
  });
});

/** Main's requests as Matter's window holds them, and the answers given in the conversation. */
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

test("a question card sends an answer once it fits its fields, or declines", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready, {
    running: true,
    questions: [
      {
        id: "q1",
        kind: "form",
        askedAt: Date.now(),
        message: "What should the quark be called?",
        fields: [
          { key: "name", title: "Name", required: true, kind: "text" },
          {
            key: "engine",
            title: "Storage",
            required: false,
            kind: "choice",
            options: [
              { value: "file", title: "A file" },
              { value: "pg", title: "Postgres" },
            ],
          },
        ],
      },
    ],
  });
  const card = container.querySelector('[aria-label="Waiting for your answer"]');
  expect(card?.textContent).toContain("What should the quark be called?");
  expect(statuses()).toEqual([]);
  await armed();
  // The card is armed, but the required name is still empty: nothing to send yet.
  expect(button("Send")?.disabled).toBe(true);
  const name = card?.querySelector<HTMLInputElement>("input");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(name, "Books");
    name?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  // One of two questions: the option is pressed, and Send sends both answers.
  await click(buttonWith("Postgres"));
  expect(button("Send")?.disabled).toBe(false);
  await click(button("Send"));
  expect(agent.acts.at(-1)).toEqual({
    owner: { kind: "matter" },
    act: {
      op: "reply",
      question: "q1",
      reply: { action: "accept", content: { name: "Books", engine: "pg" } },
    },
  });
  // Sent once: the card waits for the engine without taking another reply.
  expect(button("Decline")?.disabled).toBe(true);
});

test("a card that just appeared takes no answer for a moment, so a click meant for what was there can't answer it", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  const answers = () =>
    agent.acts.flatMap(({ act }) => (act.op === "answer" || act.op === "reply" ? [act] : []));
  const approval = (id: string): ApprovalView => ({
    id,
    askedAt: Date.now(),
    title: `Run ${id}`,
    toolKind: "execute",
    options: [{ id: "yes", name: "Allow once", kind: "allow_once" }],
  });
  await agent.view(ready, { running: true, approvals: [approval("a1")] });
  await click(button("Allow"));
  expect(answers()).toEqual([]);
  await armed();
  expect(button("Allow")?.disabled).toBe(false);
  // The next one, in its place, waits a moment of its own.
  await agent.view(ready, { running: true, approvals: [approval("a2")] });
  await click(button("Allow"));
  expect(answers()).toEqual([]);
  await armed();
  await click(button("Allow"));
  expect(answers()).toEqual([{ op: "answer", approval: "a2", option: "yes" }]);
  // So does a question.
  await agent.view(ready, {
    running: true,
    questions: [{ id: "q1", kind: "form", askedAt: Date.now(), message: "Go on?", fields: [] }],
  });
  await click(button("Decline"));
  expect(answers()).toHaveLength(1);
  await armed();
  await click(button("Decline"));
  expect(answers().at(-1)).toEqual({ op: "reply", question: "q1", reply: { action: "decline" } });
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

test("an answer shows its plan, its edits, and when", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready);
  const now = Date.now();
  const message = (id: string, text: string): Extract<Entry, { kind: "user" }> => ({
    kind: "user",
    at: now,
    delivery: { state: "accepted", turn: "t1" },
    id,
    text,
  });
  const plan = (second: "in_progress" | "completed"): Entry => ({
    kind: "plan",
    engine: "claude",
    turn: "t1",
    at: 1,
    id: "plan:t1",
    steps: [
      { content: "Find the name", status: "completed" },
      { content: "Rename it", status: second },
    ],
  });
  const edit: Entry = {
    kind: "tool",
    engine: "claude",
    toolKind: "edit",
    turn: "t1",
    at: 1,
    id: "s:1",
    title: "Edit mcp.ts",
    status: "completed",
    diffs: [
      {
        path: "src/mcp.ts",
        before: "const a = 1;\nconst b = 2;",
        after: "const a = 1;\nconst c = 2;",
      },
    ],
  };
  await agent.push({
    type: "entries",
    reset: true,
    entries: [
      message("u1", "rename it"),
      {
        ...message("u2", "and keep tests"),
        delivery: { state: "accepted", turn: "t1", steered: true },
      },
      edit,
      plan("in_progress"),
    ],
  });
  // While its turn runs, the message that went into it says so; the first
  // started the turn, so it isn't "delivered" into one. Once the turn ends,
  // neither says anything.
  await agent.view(ready, { running: true });
  expect(onScreen().match(/Delivered/g)).toHaveLength(1);
  await agent.view(ready);
  expect(onScreen()).not.toContain("Delivered");
  expect([...container.querySelectorAll("time")].map((time) => time.dateTime)).toContain(
    new Date(now).toISOString(),
  );
  const shownPlan = () => container.querySelector('[aria-label="Plan"]');
  expect(shownPlan()?.textContent).toContain("Find the name");
  expect(shownPlan()?.textContent).toContain("Rename it");

  await click(buttonWith("Edit mcp.ts"));
  expect(onScreen()).toContain("const c = 2;");
  // Each line with its sign: kept, removed, added.
  const figure = [...container.querySelectorAll("figure")].find(
    (each) => each.querySelector("figcaption")?.textContent === "src/mcp.ts",
  );
  expect(figure?.textContent).toBe("src/mcp.ts const a = 1;-const b = 2;+const c = 2;");

  // Every step done: the plan folds to one line, which opens again.
  await agent.push({
    type: "entries",
    reset: false,
    entries: [plan("completed")],
  });
  expect(shownPlan()).toBeNull();
  await click(buttonWith("Plan: 2 steps done"));
  expect(shownPlan()).not.toBeNull();
});

test("permissions sit in the agent's picker, usage beside it, and the key only while an allowed action is on", async () => {
  const agent = fakeBridge();
  let opened = 0;
  let allowed = false;
  function WithAccess({ bridge }: { bridge: AgentBridge }) {
    return (
      <ConversationHostContext.Provider
        value={conversationHost({
          allowed,
          allowedActions: () => <p>The allowed actions</p>,
          openAllowed: () => opened++,
        })}
      >
        <Conversation agent={useStore(bridge)} openExternal={() => {}} />
      </ConversationHostContext.Provider>
    );
  }
  await act(async () => root.render(<WithAccess bridge={agent.bridge} />));
  await agent.view(ready, {
    mode: {
      current: "bypassPermissions",
      values: [
        { value: "default", name: "Ask", description: "Asks before risky tools" },
        { value: "bypassPermissions", name: "Full access" },
      ],
    },
    usage: { used: 28_700, size: 200_000 },
    quota: {
      state: "ok",
      extraUsage: false,
      windows: [{ id: "five_hour", label: "5-hour", short: "5h", scope: "plan", usedPercent: 34 }],
    },
  });
  // With no allowed action on, the key has nothing to say.
  expect(button("Allowed actions")).toBeNull();
  // The mode, in the picker: the engine's own names, with what each does.
  await click(picker());
  expect(button("Permissions")?.textContent).toContain("Full access");
  await click(button("Permissions"));
  expect(container.querySelector('[role="menu"][aria-label="Permissions"]')?.textContent).toContain(
    "Asks before risky tools",
  );
  await click(buttonWith("Ask"));
  expect(agent.acts.at(-1)).toEqual({
    owner: { kind: "matter" },
    act: { op: "set-mode", mode: "default" },
  });
  // On its way: the switch shows the pick until the engine confirms it.
  await agent.view(ready, {
    mode: {
      current: "bypassPermissions",
      choice: { state: "applying", value: "default" },
      values: [
        { value: "default", name: "Ask" },
        { value: "bypassPermissions", name: "Full access" },
      ],
    },
    usage: { used: 28_700, size: 200_000 },
    quota: {
      state: "ok",
      extraUsage: false,
      windows: [{ id: "five_hour", label: "5-hour", short: "5h", scope: "plan", usedPercent: 34 }],
    },
  });
  expect(button("Permissions")?.textContent).toContain("Ask");
  // Nothing else is asked of it until the engine has confirmed that one.
  expect(button("Permissions")?.disabled).toBe(true);
  // Usage: the context as a ring at a glance; its count and the plan's windows a click away.
  expect(button("Usage")?.querySelector('meter[aria-label="Context"]')).not.toBeNull();
  expect(button("Usage")?.textContent).not.toContain("28.7K");
  await click(button("Usage"));
  const usage = container.querySelector('[role="dialog"][aria-label="Usage"]');
  expect(usage?.textContent).toContain("28.7K");
  expect(usage?.textContent).toContain("200K");
  expect(usage?.textContent).toContain("5-hour");
  expect(usage?.textContent).toContain("34%");
  // Lit while one is on, the key opens the list of allowed actions where it is.
  allowed = true;
  await act(async () => root.render(<WithAccess bridge={agent.bridge} />));
  expect(button("Allowed actions")?.hasAttribute("data-on")).toBe(true);
  await click(button("Allowed actions"));
  expect(
    container.querySelector('[role="dialog"][aria-label="Allowed actions"]')?.textContent,
  ).toContain("The allowed actions");
  expect(opened).toBe(0);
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

test("a limit reached says when it resets, where the context reading was", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  const resetsAt = Date.now() + 3_600_000;
  await agent.view(ready, {
    quota: {
      state: "reached",
      extraUsage: false,
      windows: [
        {
          id: "five_hour",
          label: "5-hour",
          short: "5h",
          scope: "plan",
          usedPercent: 100,
          resetsAt,
        },
      ],
    },
  });
  expect(button("Usage")?.textContent).toContain(
    new Date(resetsAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }),
  );
});

test("after Matter starts again, the box says which files the draft carried didn't come back, and its gluons come back whole", async () => {
  const spec: GluonRef = {
    quark: { id: "notes", installation: "inst-n", title: "Notes" },
    kind: "note",
    id: "n-1",
    title: "The spec",
  };
  keepAttached(HERE, MATTER, { files: ["screen.png"], gluons: [spec] });
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready);
  const said = () =>
    [...container.querySelectorAll('[role="status"]')].map((line) => line.textContent);
  expect(said()).toContain("screen.png didn't come back after Matter restarted. Attach it again.");
  expect(attached()).toEqual(["The spec"]);
  // Said once: another start doesn't say it again.
  expect(keptAttached(HERE, MATTER)).toEqual({ files: [], gluons: [spec] });
  // What the draft carries now is kept for the next start; once a message goes, the line goes.
  const conversation = container.querySelector('[aria-label="Conversation"]');
  await act(async () => {
    conversation?.dispatchEvent(carrying("drop", [file("notes.md")], "dataTransfer"));
  });
  await act(async () => {});
  expect(keptAttached(HERE, MATTER).files).toEqual(["notes.md"]);
  await type("look");
  expect(said()).not.toContain(
    "screen.png didn't come back after Matter restarted. Attach it again.",
  );
  expect(keptAttached(HERE, MATTER)).toEqual({ files: [], gluons: [] });
});

test("a change to a draft reaches the disk within a second, however much the person types meanwhile", async () => {
  let written = 0;
  const agent = fakeBridge();
  // Main writes the window's storage to disk as it's asked.
  agent.bridge.keepDrafts = async () => {
    written += 1;
  };
  await show(agent.bridge);
  await agent.view(ready);
  await write("A");
  await write("A whole thought");
  expect(written).toBe(0);
  await act(async () => vi.advanceTimersByTime(KEPT_WITHIN_MS));
  expect(written).toBe(1);
});

test("a draft comes back as Matter starts again, and what is typed is kept for the next start", async () => {
  keepDraft(HERE, MATTER, { text: "Half a thought", chips: [] }, 1);
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready);
  expect(await draft()).toBe("Half a thought");
  await write("A whole thought");
  expect(keptDraft(HERE, MATTER).text).toBe("A whole thought");
  // Sent, nothing is kept.
  await press("Enter");
  expect(keptDraft(HERE, MATTER).text).toBe("");
});

test("recalling the latest message sends it through Matter’s agent bridge", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready);
  const sent = (id: string, text: string): Entry => ({
    kind: "user",
    id,
    at: 1,
    text,
    delivery: { state: "accepted", turn: id },
  });
  await agent.push({
    type: "entries",
    entries: [sent("u1", "list the quarks"), sent("u2", "deploy web-app")],
    reset: true,
  });
  await write("half typed");
  // From the first line, one press goes back.
  await press("ArrowUp");
  expect(await draft()).toBe("deploy web-app");
  // Brought back, it sends as typed.
  await press("Enter");
  expect(agent.window.at(-1)).toEqual({
    op: "send",
    id: expect.any(String),
    text: "deploy web-app",
  });
});

test("typing / offers the engine's commands, and the arrows and Enter or a click put one in the message", async () => {
  const { bridge, window, view } = fakeBridge();
  await show(bridge);
  await view(ready);
  // Matter's own command, where the conversation offers it.
  await write("/");
  expect(offered()).toEqual(["> /sideAsk a side question without adding to the chat"]);

  await view(ready, {
    commands: [
      { name: "review", description: "Review changes", hint: "what to review" },
      { name: "compact", description: "Compact the conversation" },
      { name: "init" },
    ],
  });
  await write("/");
  // Matter's first, then the engine's in its order.
  expect(offered()).toEqual([
    "> /sideAsk a side question without adding to the chat",
    "/reviewwhat to reviewReview changes",
    "/compactCompact the conversation",
    "/init",
  ]);
  await press("ArrowDown");
  await press("ArrowUp");
  await press("ArrowUp");
  expect(offered()[3]).toBe("> /init");
  await press("ArrowUp");
  await press("ArrowUp");
  await press("Enter");
  expect(await draft()).toBe("/review ");
  expect(offered()).toEqual([]);
  expect(window.some((request) => request.op === "send")).toBe(false);

  await write("/i the repo");
  // The caret moves back into the command, as a click there puts it.
  await caretAt(await input(), 2);
  // Those starting with what is typed first, whoever offers them.
  expect(offered()).toEqual([
    "> /init",
    "/sideAsk a side question without adding to the chat",
    "/reviewwhat to reviewReview changes",
  ]);
  await press("Escape");
  expect(offered()).toEqual([]);

  await write("/c");
  // The input names the list and the option the arrows are on.
  const active = document.getElementById(
    (await input()).getAttribute("aria-activedescendant") ?? "",
  );
  expect(active?.textContent).toBe("/compactCompact the conversation");
  await click(active);
  expect(await draft()).toBe("/compact ");
  await press("Enter");
  expect(window).toContainEqual({ op: "send", id: expect.any(String), text: "/compact " });
});

test("typing @ where the agent's folder can't be read says why, in the menu", async () => {
  const { bridge, view } = fakeBridge();
  await show(bridge);
  await view(ready);
  await write("@");
  // The fake bridge's folder can't be read.
  await vi.waitFor(() =>
    expect(
      container.querySelector('[role="listbox"][aria-label="Files"] [role="status"]')?.textContent,
    ).toBe("No files here"),
  );
});

/** The chips waiting to go with the next message, as they read. */
const attached = () =>
  [...container.querySelectorAll('[aria-label="Attached"] li')].map((chip) => chip.textContent);
const file = (name: string) => new File([new Uint8Array([1, 2, 3])], name);
/** An event carrying files, as a drop or a paste delivers them. */
const carrying = (type: string, files: File[], field: "dataTransfer" | "clipboardData") =>
  Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    [field]: { files, types: ["Files"], getData: () => "" },
  });

test("files dropped, pasted or picked go with the next message, each removable; one refused says why and never goes", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready);
  const conversation = container.querySelector('[aria-label="Conversation"]');
  await act(async () => {
    conversation?.dispatchEvent(carrying("dragover", [], "dataTransfer"));
    conversation?.dispatchEvent(carrying("drop", [file("notes.md")], "dataTransfer"));
  });
  await act(async () => {
    (await input()).dispatchEvent(carrying("paste", [file("screen.png")], "clipboardData"));
  });
  const picker = container.querySelector<HTMLInputElement>('input[type="file"]');
  await act(async () => {
    if (!picker) throw new Error("no picker");
    Object.defineProperty(picker, "files", {
      value: [file("refused.bin"), file("draft.txt")],
      configurable: true,
    });
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => {});
  expect(attached()).toEqual([
    "notes.md",
    "screen.png",
    "refused.binrefused.bin couldn't be read",
    "draft.txt",
  ]);
  await click(button("Remove draft.txt"));
  // Words and the kept ones go together; the refused one never does.
  await type("look at these");
  const sent = agent.window.at(-1);
  expect(sent).toMatchObject({ op: "send", text: "look at these" });
  expect(sent?.op === "send" && sent.attachments?.map((item) => item.name)).toEqual([
    "notes.md",
    "screen.png",
  ]);
  expect(attached()).toEqual([]);
  // Attachments alone are a message too.
  await act(async () => {
    conversation?.dispatchEvent(carrying("drop", [file("alone.pdf")], "dataTransfer"));
  });
  await act(async () => {});
  await click(button("Send"));
  expect(agent.window.at(-1)).toMatchObject({
    op: "send",
    text: "",
    attachments: [{ name: "alone.pdf" }],
  });
});

test("a sent message shows its attachments, each opening the copy Matter kept", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready);
  const shot: Attachment = {
    id: "7c6b1d1e-0000-4000-8000-00000000000a",
    name: "shot.png",
    kind: "image",
    type: "image/png",
    size: 3,
  };
  const report: Attachment = {
    ...shot,
    id: "7c6b1d1e-0000-4000-8000-00000000000b",
    name: "report.pdf",
    kind: "file",
    type: "application/pdf",
  };
  const window: Attachment = {
    ...shot,
    id: "7c6b1d1e-0000-4000-8000-00000000000c",
    name: "Board.png",
    window: { id: "quark:board", title: "Board", quark: "board", view: "reports" },
  };
  await agent.push({
    type: "entries",
    entries: [
      {
        kind: "user",
        id: "u1",
        at: 1,
        text: "",
        attachments: [shot, report, window],
        delivery: { state: "accepted", turn: "t1" },
      },
    ],
    reset: true,
  });
  const list = container.querySelector('[aria-label="Attachments"]');
  expect(
    [...(list?.querySelectorAll("button") ?? [])].map((item) => item.getAttribute("aria-label")),
  ).toEqual(["Open shot.png", "Open report.pdf", "Open Board"]);
  await click(button("Open report.pdf"));
  expect(agent.openedCopies).toEqual([{ id: report.id, name: report.name }]);
});

test("a picture sent with a message opens large over the conversation from its small one's address, stepping by the arrows, and asks the bridge nothing", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(ready);
  const picture = (id: string, name: string): Attachment => ({
    id: `7c6b1d1e-0000-4000-8000-00000000000${id}`,
    name,
    kind: "image",
    type: "image/png",
    size: 3,
  });
  const shot = picture("a", "shot.png");
  const report: Attachment = {
    ...picture("b", "report.pdf"),
    kind: "file",
    type: "application/pdf",
  };
  const plan = picture("c", "plan.png");
  await agent.push({
    type: "entries",
    entries: [
      {
        kind: "user",
        id: "u1",
        at: 1,
        text: "",
        attachments: [shot, report, plan],
        delivery: { state: "accepted", turn: "t1" },
      },
    ],
    reset: true,
  });
  const small = [...container.querySelectorAll(".conversation-attachment-image")].map((image) =>
    image.getAttribute("src"),
  );
  const viewer = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const large = () => viewer()?.querySelector("img")?.getAttribute("src");
  const key = (name: string) =>
    act(async () => {
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent("keydown", { key: name, bubbles: true }),
      );
    });
  // Pressed as a key or Chromium's pointer presses it: focused, then clicked.
  const opener = button("Open shot.png");
  const press = () => {
    opener?.focus();
    return click(opener);
  };
  await press();
  expect([viewer()?.getAttribute("aria-label"), large()]).toEqual(["shot.png", small[0]]);
  // A message's pictures step by the arrows, round from either end; a file isn't among them.
  await key("ArrowRight");
  expect([viewer()?.getAttribute("aria-label"), large()]).toEqual(["plan.png", small[1]]);
  await key("ArrowRight");
  expect(viewer()?.getAttribute("aria-label")).toBe("shot.png");
  await key("ArrowLeft");
  expect(viewer()?.getAttribute("aria-label")).toBe("plan.png");
  // Its close control, Escape and a press outside it each close it, and the focus goes back.
  const closer = [...(viewer()?.querySelectorAll("button") ?? [])].find(
    (each) => each.getAttribute("aria-label") === "Close",
  );
  await click(closer ?? null);
  expect(viewer()).toBeNull();
  expect(document.activeElement).toBe(opener);
  await press();
  await key("Escape");
  expect(viewer()).toBeNull();
  expect(document.activeElement).toBe(opener);
  await press();
  await click(document.querySelector(".matter-dialog-backdrop-btn"));
  expect(viewer()).toBeNull();
  expect(agent.openedCopies).toEqual([]);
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

test("a second side question closes the first, and leaving the conversation closes the one open", async () => {
  const agent = fakeBridge();
  const opened: string[] = [];
  const closed: string[] = [];
  agent.bridge.side = {
    open: async () => {
      const side = String(opened.length + 1).repeat(32);
      opened.push(side);
      return { ok: true, conversation: { kind: "side", side } };
    },
    close: async (side) => {
      closed.push(side.side);
      return { ok: true };
    },
  };
  await show(agent.bridge);
  await agent.view(ready);
  await agent.push({ type: "entries", entries: [...turn(1)], reset: true });
  await agent.push({
    type: "entries",
    entries: [{ kind: "turn", id: "t1", at: 2, outcome: "completed" } as Entry],
    reset: false,
  });
  const ask = async () => {
    await click(shown(container.querySelectorAll('button[aria-label^="More for"]')).at(-1) ?? null);
    await click(
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
        item.textContent?.startsWith("Side question"),
      ) ?? null,
    );
  };
  await ask();
  expect(opened).toHaveLength(1);
  await ask();
  expect(closed).toEqual([opened[0]]);
  expect(opened).toHaveLength(2);
  await act(async () => root.unmount());
  expect(closed).toEqual([opened[0], opened[1]]);
  root = createRoot(container);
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

test("the picker opens on its search; Enter takes the first model that fits, and the arrows walk each column", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  await agent.view(
    {
      ...ready,
      options: [
        ...ready.options,
        {
          id: "effort",
          name: "Effort",
          current: "high",
          values: [
            { value: "low", name: "Low" },
            { value: "high", name: "High" },
          ],
        },
      ],
    },
    { engines: [engineChoice("claude"), engineChoice("pi")] },
  );
  await click(picker());
  const focused = () =>
    document.activeElement?.querySelector(".matter-menu-name")?.textContent ??
    document.activeElement?.getAttribute("aria-label");
  const walk = async (key: string, presses: number) => {
    const seen: (string | null | undefined)[] = [];
    for (let press = 0; press < presses; press += 1) {
      await act(async () => {
        document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
      seen.push(focused());
    }
    return seen;
  };
  // Opened, the keys go to the search over the models.
  expect(focused()).toBe("Search models");
  // Down from it is the first model; the arrows go round its column.
  expect(await walk("ArrowDown", 3)).toEqual(["Opus", "Sonnet", "Opus"]);
  expect(await walk("ArrowUp", 1)).toEqual(["Sonnet"]);
  (await inPicker("Effort", "Low"))?.focus();
  expect(await walk("ArrowDown", 2)).toEqual(["High", "Low"]);
  // Typed into, the search narrows the models, and Enter takes the first that fits.
  const search = container.querySelector<HTMLInputElement>('input[aria-label="Search models"]');
  if (!search) throw new Error("No search");
  search.focus();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, "son");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(
    [...container.querySelectorAll('[role="radiogroup"][aria-label="Model"] [role="radio"]')].map(
      (item) => item.querySelector(".matter-menu-name")?.textContent,
    ),
  ).toEqual(["Sonnet"]);
  await act(async () => {
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(picker()?.getAttribute("aria-expanded")).toBe("false");
  expect(agent.window.at(-1)).toEqual({ op: "set-option", option: "model", value: "sonnet" });
});

test("a conversation that hasn't started offers its engine's models, and says why where it can't", async () => {
  const agent = fakeBridge();
  await show(agent.bridge);
  // Resting, never connected: what it offers is its engine's catalogue.
  await agent.view({ ...ready, connection: { state: "stopped" } });
  expect(await inPicker("Model", "Sonnet")).not.toBeNull();
  await click(picker());
  await agent.view({
    ...ready,
    connection: { state: "stopped" },
    options: [],
    optionsProblem: { message: "Claude isn't downloaded.", guidance: "Download it in Settings." },
  });
  await click(picker());
  const menu = container.querySelector('[role="dialog"][aria-label="Agent and model"]');
  expect(menu?.textContent).toContain("Claude isn't downloaded. Download it in Settings.");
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
