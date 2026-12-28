import {
  type ComponentType,
  type ReactNode,
  act as reactAct,
  useLayoutEffect,
  useState,
} from "react";
import type { AgentEvent, AgentReply, AgentRequest } from "../src/agent/bridge.ts";
import type { EngineId } from "../src/agent/engines.ts";
import type { PersonAct } from "../src/agent/protocol.ts";
import type { AgentView, EngineView, SessionView } from "../src/agent/view.ts";
import type { AgentStatus, Model } from "../src/renderer/shell/agent.ts";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import type { Problem } from "../src/sdk/errors.ts";
import { agentBridge, desktopBridge } from "./bridge-fixture.ts";

/** React's `act`, and then a turn of the event loop: what the agent said
 * reaches the page's atoms, and their readers, a turn after it is said. */
const act = (work: () => unknown) =>
  reactAct(async () => {
    await work();
    await new Promise<void>((turn) => setImmediate(turn));
  });

/** Matter's agent as a test stands in for it: what it reports now, a word
 * to whoever listens when that changes, and main's answers to what a page asks. */
export interface AgentStore {
  get(): AgentStatus;
  subscribe(listener: () => void): () => void;
  request(request: AgentRequest): Promise<AgentReply>;
  act(act: PersonAct): Promise<AgentReply>;
  models(
    engine: EngineId,
  ): Promise<{ ok: true; models: Model[] } | { ok: false; problem: Problem }>;
}

/** What main answers a request no agent takes. */
const UNTAKEN = { ok: false, problem: { message: "Matter couldn't take that" } } as const;

/** A page whose agent is `store`: what it reports reaches the page's atoms
 * as main's pushes would, each time it says so or the test draws again. */
function OnPage({ store, children }: { store: AgentStore; children: ReactNode }) {
  const said = store.get();
  const [page] = useState(() => {
    let push = (_: AgentEvent) => {};
    const now = { store };
    const bridge = agentBridge({
      request: (request) => now.store.request(request),
      act: (_owner, act) => now.store.act(act),
      // The store's models, as main answers an engine's choices.
      options: async (...asked) => {
        optionsAsked.push(asked);
        const [engine] = asked;
        const read = await now.store.models(engine);
        if (!read.ok) return read;
        const values = read.models;
        return {
          ok: true,
          options: { options: [{ id: "model", name: "Model", value: "default", values }] },
        };
      },
      view: async () => now.store.get().view,
      subscribe: (listener) => {
        push = listener;
        return () => {};
      },
    });
    const say = ({ view, ended }: AgentStatus) =>
      push(ended ? { type: "ended", ...ended } : { type: "view", view });
    return { bridge, now, say, desktop: desktopBridge() };
  });
  page.now.store = store;
  useLayoutEffect(() => store.subscribe(() => page.say(store.get())), [page, store]);
  useLayoutEffect(() => page.say(said), [page, said]);
  return (
    <ShellAtoms bridge={page.desktop} agent={page.bridge}>
      {children}
    </ShellAtoms>
  );
}

/** Each read of an engine's choices a page's agent was asked, as the page
 * asked it: the engine, and how the person came to it. */
export const optionsAsked: unknown[][] = [];

/** `Component` on a page whose agent is the store handed as its `name` prop,
 * as it was handed the agent before the page held it. */
export function onPage<Props extends object, Name extends string>(
  Component: ComponentType<Props>,
  name: Name,
) {
  return function Paged(props: Props & Record<Name, AgentStore>) {
    const { [name]: store, ...rest } = props as Record<string, unknown>;
    return (
      <OnPage store={store as AgentStore}>
        <Component {...(rest as Props)} />
      </OnPage>
    );
  };
}

/** Not on this computer: Install runs its own installer. */
const ABSENT: EngineView = {
  program: { by: "none" },
  get: { by: "installer", command: "curl -fsSL https://example.test/install.sh | bash" },
  install: { state: "absent" },
  signIn: { state: "idle" },
};
export const INSTALLED: EngineView = {
  program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
  get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
  install: { state: "installed", version: "1" },
  signIn: { state: "idle" },
};

/** A conversation on `engine`, at rest and not yet connected. */
export const sessionOn = (engine: EngineId, partial: Partial<SessionView> = {}): SessionView => ({
  engine,
  auth: { state: "unknown" },
  connection: { state: "stopped" },
  options: [],
  running: false,
  queued: [],
  approvals: [],
  questions: [],
  commands: [],
  ...partial,
});

/** The agent's view with Matter's four engines none downloaded and nothing
 * chosen, but for `partial`. */
export const viewOf = (partial: Partial<AgentView> = {}): AgentView => ({
  engines: { claude: ABSENT, codex: ABSENT, opencode: ABSENT, pi: ABSENT, antigravity: ABSENT },
  session: null,
  ...partial,
});

/** The same with each engine the person's own install, and `session` open. */
export const installedView = (session: SessionView): AgentView => ({
  engines: {
    claude: INSTALLED,
    codex: INSTALLED,
    opencode: INSTALLED,
    pi: INSTALLED,
    antigravity: INSTALLED,
  },
  session,
});
/** A session running on Claude, signed in. */
export const runningSession = (partial: Partial<SessionView> = {}) =>
  sessionOn("claude", {
    auth: { state: "signedIn", label: "Claude Max" },
    connection: { state: "ready" },
    running: true,
    ...partial,
  });

/** Matter's agent as a window reads it, from a view the test sets: what the
 * window asked of it, each answered `reply` (taken, unless the test says). */
export function fakeAgent(view: AgentView | null) {
  const asked: AgentRequest[] = [];
  const listeners = new Set<() => void>();
  let snapshot = { view };
  // As main answers: a pick says where it went, here on the engine at once.
  let reply: (request: AgentRequest) => AgentReply | Promise<AgentReply> = (request) =>
    request.type === "choose" ? { ok: true, picked: "applied" } : { ok: true };
  const store: AgentStore = {
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    get: () => snapshot,
    request: async (request) => {
      asked.push(request);
      return reply(request);
    },
    act: async () => UNTAKEN,
    models: async () => UNTAKEN,
  };
  return {
    store,
    asked,
    /** The agent reports `next`. */
    show: (next: AgentView) =>
      act(async () => {
        snapshot = { view: next };
        for (const listener of listeners) listener();
      }),
    /** How the agent answers from now on. */
    answers(next: (request: AgentRequest) => AgentReply | Promise<AgentReply>) {
      reply = next;
    },
  };
}
