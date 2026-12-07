// @vitest-environment jsdom

import { useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import type { ConversationHost } from "@matter/ui/host";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vitest";
import type { AgentBridge, AgentRequest } from "../src/agent/bridge.ts";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { windowAreaAtom } from "../src/renderer/use-window-area.ts";
import { isCodedFailure } from "../src/sdk/coded-error.ts";
import type { MatterState, QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { IPC_FAILURE } from "../src/sdk/ipc-failure.ts";
import { wireMatterState } from "../src/server/wire-state.ts";
import {
  fakeAgent,
  INSTALLED,
  onPage,
  optionsAsked,
  sessionOn,
  viewOf,
} from "./agent-store-fixture.tsx";
import { desktopBridge } from "./bridge-fixture.ts";
import { useOwnHost } from "./own-host.ts";

/** A running quark that serves the hook, with what the page reads of it. */
const serving = (id: string) =>
  ({
    installation: `${id}-install`,
    status: "ready",
    manifest: { id, operations: [], services: { [`${id}.shell`]: {} } },
  }) as unknown as QuarkDescriptor;
const stateOf = (...quarks: QuarkDescriptor[]): MatterState => ({
  quarks,
  permissions: { installations: {}, seeWindows: true },
  hostStatus: "ready",
});

/** The host Matter's page gives its conversations while main says its quarks
 * are `state` (`null`: main hasn't said yet), as the page holds it now, and
 * how main says the quarks changed. */
async function pageWith(state: MatterState | null, bridge: Partial<DesktopBridge> = {}) {
  let host: ConversationHost | undefined;
  const listeners = new Set<(state: MatterState) => void>();
  function Page() {
    host = useOwnHost({ bridge: page, allowed: false });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  onTestFinished(() => act(() => root.unmount()));
  const page = desktopBridge({
    state: () =>
      state ? Promise.resolve(wireMatterState(state)) : new Promise<MatterState>(() => {}),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    ...bridge,
  });
  // An atom's update reaches its readers a turn of the event loop later.
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  await act(async () => {
    root.render(
      <ShellAtoms bridge={page}>
        <Page />
      </ShellAtoms>,
    );
    await settle();
  });
  const now = () => {
    if (!host) throw new Error("The page drew no host");
    return host;
  };
  const push = (next: MatterState) =>
    act(async () => {
      const wired = wireMatterState(next);
      for (const listener of listeners) listener(wired);
      await settle();
    });
  return { now, push };
}
const hostWith = async (state: MatterState | null, bridge: Partial<DesktopBridge> = {}) =>
  (await pageWith(state, bridge)).now();

test("a conversation hears Matter's current engine from its page's agent, independently of the engine list", async () => {
  const agent = fakeAgent(null);
  function Page() {
    const host = useOwnHost({ bridge: {} as DesktopBridge, allowed: false });
    const engine = useSyncExternalStore(host.setupChanges.subscribe, host.engine);
    return <output aria-label="Matter engine">{engine ?? "Unchosen"}</output>;
  }
  const MatterPage = onPage(Page, "agent");
  const element = document.createElement("div");
  const root = createRoot(element);
  onTestFinished(() => act(() => root.unmount()));
  await act(async () => root.render(<MatterPage agent={agent.store} />));
  const shown = () => element.querySelector('output[aria-label="Matter engine"]')?.textContent;
  expect(shown()).toBe("Unchosen");
  await agent.show(viewOf());
  expect(shown()).toBe("Unchosen");
  await agent.show(viewOf({ session: sessionOn("opencode") }));
  expect(shown()).toBe("opencode");
  await agent.show(viewOf({ session: sessionOn("codex") }));
  expect(shown()).toBe("codex");
});

test("conversations are offered Run only while exactly one running quark serves the hook", async () => {
  expect((await hostWith(null)).runShell).toBeUndefined();
  expect((await hostWith(stateOf())).runShell).toBeUndefined();
  expect(
    (await hostWith(stateOf(serving("terminal"), serving("console")))).runShell,
  ).toBeUndefined();
  expect((await hostWith(stateOf(serving("terminal")))).runShell).toBeTypeOf("function");
});

test("Run follows the quarks as main says they change", async () => {
  const page = await pageWith(stateOf(serving("terminal")));
  expect(page.now().runShell).toBeTypeOf("function");
  await page.push(stateOf(serving("terminal"), serving("console")));
  expect(page.now().runShell).toBeUndefined();
  await page.push(stateOf(serving("console")));
  expect(page.now().runShell).toBeTypeOf("function");
});

test("a run sends main the code and its conversation, and main's refusal rejects as the coded failure it is", async () => {
  const sent: unknown[][] = [];
  const refusals: unknown[] = [
    {
      [IPC_FAILURE]: true,
      code: "SHELL_REFUSED",
      message: "That folder is gone.",
      guidance: "Open it again.",
    },
    { [IPC_FAILURE]: true, message: "Matter couldn't do that" },
  ];
  const host = await hostWith(stateOf(serving("terminal")), {
    runShell: async (...args) => {
      sent.push(args);
      // As the preload rejects: with the data main answered.
      if (args[0] === "refuse") throw refusals.shift();
    },
  });
  const owner = { kind: "matter" } as const;
  await expect(host.runShell?.("ls -la\n", owner)).resolves.toBeUndefined();
  expect(sent).toEqual([["ls -la\n", owner]]);
  const coded = await host.runShell?.("refuse", owner).catch((error: unknown) => error);
  expect(isCodedFailure(coded)).toBe(true);
  expect(coded).toMatchObject({
    code: "SHELL_REFUSED",
    message: "That folder is gone.",
    guidance: "Open it again.",
  });
  // A failure main didn't code stays one no screen reads as coded.
  const unexpected = await host.runShell?.("refuse", owner).catch((error: unknown) => error);
  expect(unexpected).toBeInstanceOf(Error);
  expect(isCodedFailure(unexpected)).toBe(false);
});

test("the permissions a quark's conversation asks for are chosen through Matter's agent, drawn under the quark window's own registry", async () => {
  const requests: AgentRequest[] = [];
  const agent = {
    request: async (request: AgentRequest) => {
      requests.push(request);
      return { ok: true };
    },
    view: () => new Promise(() => {}),
    subscribe: () => () => {},
  } as unknown as AgentBridge;
  let host: ConversationHost | undefined;
  function Page() {
    host = useOwnHost({ bridge: {} as DesktopBridge, allowed: false });
    return null;
  }
  const page = createRoot(document.createElement("div"));
  onTestFinished(() => act(() => page.unmount()));
  await act(async () => {
    page.render(
      <ShellAtoms bridge={desktopBridge({})} agent={agent}>
        <Page />
      </ShellAtoms>,
    );
  });
  if (!host) throw new Error("The page drew no host");
  const choice = host.accessChoice();
  // A quark's window draws its conversation under its run's own registry (`bound`).
  const element = document.createElement("div");
  const quark = createRoot(element);
  onTestFinished(() => act(() => quark.unmount()));
  await act(async () => {
    quark.render(
      <RegistryContext.Provider value={AtomRegistry.make()}>{choice}</RegistryContext.Provider>,
    );
  });
  const asks = element.querySelector<HTMLButtonElement>(
    'button[aria-label="Asks before each change"]',
  );
  if (!asks) throw new Error("No permission card drew");
  await act(async () => {
    asks.click();
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
  expect(requests).toEqual([{ type: "set-access", access: "asks" }]);
  expect(element.textContent).not.toContain("Matter couldn't take that");
});

test("with no agent chosen, the host's setup step opens Matter's chooser", async () => {
  const agent = fakeAgent(null);
  function Page() {
    const host = useOwnHost({ bridge: {} as DesktopBridge, allowed: false });
    const area = useAtomValue(windowAreaAtom);
    return (
      <>
        {host.engineSetup(host.engine(), "stopped")}
        <output aria-label="Open window">{area.active}</output>
      </>
    );
  }
  const MatterPage = onPage(Page, "agent");
  const element = document.createElement("div");
  const root = createRoot(element);
  onTestFinished(() => act(() => root.unmount()));
  await act(async () => root.render(<MatterPage agent={agent.store} />));
  const setup = element.querySelector('section[aria-label="Choose an agent"]');
  expect(setup?.textContent).toContain("No agent chosen yet");
  const choose = [...element.querySelectorAll("button")].find(
    (button) => button.textContent === "Choose an agent",
  );
  if (!choose) throw new Error("No agent chooser button");
  await act(async () => {
    choose.click();
  });
  expect(element.querySelector('output[aria-label="Open window"]')?.textContent).toBe(
    "conversation",
  );
});

test("a box's chosen engine reaches Matter's agent as chosen, any other read as a listing, a download keeps every box on it waiting, said, and a conversation resting without it says its send readies it", async () => {
  optionsAsked.length = 0;
  const agent = fakeAgent(viewOf({ engines: { ...viewOf().engines, claude: INSTALLED } }));
  let host: ConversationHost | undefined;
  function Page() {
    host = useOwnHost({ bridge: {} as DesktopBridge, allowed: false });
    return null;
  }
  const MatterPage = onPage(Page, "agent");
  const root = createRoot(document.createElement("div"));
  onTestFinished(() => act(() => root.unmount()));
  await act(async () => root.render(<MatterPage agent={agent.store} />));
  if (!host) throw new Error("The page drew no host");
  const page = host;
  await act(async () => {
    await page.engineOptions("claude", { chosen: true }).catch(() => {});
    await page.engineOptions("codex").catch(() => {});
  });
  expect(optionsAsked).toEqual([["claude", { chosen: true }], ["codex"]]);
  expect(page.engineReadiness?.("claude", "stopped")).toBeUndefined();
  await agent.show(
    viewOf({
      engines: {
        ...viewOf().engines,
        claude: {
          ...INSTALLED,
          firstUse: { state: "downloading", doing: "Downloading Claude's SDK from npm" },
        },
      },
    }),
  );
  expect(page.engineReadiness?.("claude", "stopped")).toEqual({
    kind: "readying",
    why: "Getting Claude ready",
    detail: "A one-time download",
    queued: "Waits for Claude",
  });
  // Getting ready takes every box's Send: a conversation connecting, one open.
  expect(page.engineReadiness?.("claude", "connecting")).toEqual({
    kind: "readying",
    why: "Getting Claude ready",
    detail: "A one-time download",
    queued: "Waits for Claude",
  });
  expect(page.engineReadiness?.("claude", "failed")).toEqual({
    kind: "readying",
    why: "Getting Claude ready",
    detail: "A one-time download",
    queued: "Waits for Claude",
  });
  // Not here and not downloading, a conversation resting on it says its
  // send readies it; nothing else waits on it.
  await agent.show(
    viewOf({
      engines: { ...viewOf().engines, claude: { ...INSTALLED, firstUse: { state: "needed" } } },
    }),
  );
  expect(page.engineReadiness?.("claude", "stopped")).toEqual({
    kind: "note",
    placeholder: "Claude gets ready when you send",
  });
  expect(page.engineReadiness?.("claude", "connecting")).toBeUndefined();
  // Its download failed, wherever it was asked: every conversation resting on
  // it says that failure, with a Try again that is the person's use.
  const problem = {
    code: "ENGINE_START_FAILED",
    message: "Claude's download from registry.npmjs.org stopped before it was whole",
  };
  await agent.show(
    viewOf({
      engines: {
        ...viewOf().engines,
        claude: { ...INSTALLED, firstUse: { state: "failed", problem } },
      },
    }),
  );
  const failed = page.engineReadiness?.("claude", "stopped");
  expect(failed).toMatchObject({ kind: "failed", problem });
  // Signing in wouldn't help a download: no conversation offers it for one.
  expect(page.signInAction?.("claude")).toBeUndefined();
  agent.asked.length = 0;
  await act(async () => (failed?.kind === "failed" ? failed.tryAgain?.() : undefined));
  expect(agent.asked).toEqual([{ type: "ready-engine", engine: "claude" }]);
});
