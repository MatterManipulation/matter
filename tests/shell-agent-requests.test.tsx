// @vitest-environment jsdom
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import type { AgentEvent, AgentReply, AgentRequest } from "../src/agent/bridge.ts";
import type { AgentView } from "../src/agent/view.ts";
import { engineModelsAtom, useAgent } from "../src/renderer/shell/agent.ts";
import { ShellAtoms, shellValues } from "../src/renderer/shell/registry.tsx";
import { agentBridge, desktopBridge } from "./bridge-fixture.ts";
import { HERE } from "./window-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

/** Main's agent, answering each request when the test says, by its type. */
function agentWhoWaits() {
  const answers = new Map<string, (reply: AgentReply) => void>();
  const asked: AgentRequest[] = [];
  const bridge = agentBridge({
    request: (request) => {
      asked.push(request);
      return new Promise((resolve) => answers.set(request.type, resolve));
    },
  });
  return { bridge, asked, answer: (type: string, reply: AgentReply) => answers.get(type)?.(reply) };
}

/** A part of Matter's window that asks the agent `request` when pressed:
 * what each press heard back. */
function Asker({ request, heard }: { request: AgentRequest; heard: Promise<unknown>[] }) {
  const agent = useAgent();
  return (
    <button type="button" onClick={() => void heard.push(agent.request(request))}>
      Ask
    </button>
  );
}

test("a request to the agent outlives the window that asked, and that ask hears main's answer", async () => {
  const main = agentWhoWaits();
  const container = document.createElement("div");
  const root = createRoot(container);
  const heard: Promise<unknown>[] = [];
  const page = (window: boolean) =>
    act(async () =>
      root.render(
        <ShellAtoms bridge={desktopBridge()} agent={main.bridge}>
          {window && <Asker request={{ type: "greet" }} heard={heard} />}
        </ShellAtoms>,
      ),
    );
  await page(true);
  await act(async () => container.querySelector("button")?.click());
  await page(false);
  main.answer("greet", { ok: false, problem: { message: "The agent isn't signed in." } });
  expect(await heard[0]).toEqual({ message: "The agent isn't signed in." });
  expect(main.asked).toEqual([{ type: "greet" }]);
  await act(async () => root.unmount());
});

test("two requests to the agent at once each hear their own answer, whatever its order", async () => {
  const main = agentWhoWaits();
  const container = document.createElement("div");
  const root = createRoot(container);
  const greeting: Promise<unknown>[] = [];
  const choosing: Promise<unknown>[] = [];
  await act(async () =>
    root.render(
      <ShellAtoms bridge={desktopBridge()} agent={main.bridge}>
        <Asker request={{ type: "greet" }} heard={greeting} />
        <Asker request={{ type: "choose", engine: "codex" }} heard={choosing} />
      </ShellAtoms>,
    ),
  );
  const [greet, choose] = container.querySelectorAll("button");
  await act(async () => greet?.click());
  await act(async () => choose?.click());
  main.answer("choose", { ok: false, problem: { message: "Codex isn't downloaded." } });
  main.answer("greet", { ok: true });
  expect(await choosing[0]).toEqual({ message: "Codex isn't downloaded." });
  expect(await greeting[0]).toBeUndefined();
  await act(async () => root.unmount());
});

test("a request main refuses after the window moved on reads in main's words, not as unreached", async () => {
  const refusing = agentBridge({
    request: async () => {
      throw {
        matterFailure: true,
        code: "INVALID_INPUT",
        message: "That engine isn't one Matter knows.",
      };
    },
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  const heard: Promise<unknown>[] = [];
  const page = (window: boolean) =>
    act(async () =>
      root.render(
        <ShellAtoms bridge={desktopBridge()} agent={refusing}>
          {window && <Asker request={{ type: "greet" }} heard={heard} />}
        </ShellAtoms>,
      ),
    );
  await page(true);
  await act(async () => container.querySelector("button")?.click());
  await page(false);
  expect(await heard[0]).toMatchObject({
    code: "INVALID_INPUT",
    message: "That engine isn't one Matter knows.",
  });
  await act(async () => root.unmount());
});

test("an engine's models are read once per sign-in, not again on every change to the agent's view", async () => {
  let push = (_: AgentEvent) => {};
  let reads = 0;
  const view = (running: boolean): AgentView =>
    ({
      engines: {
        claude: { install: { state: "installed", version: "1" }, signIn: { state: "idle" } },
      },
      session: null,
      // A change that says nothing of Claude's sign-in or choices.
      ...(running ? { engineChoice: { state: "applying", value: "claude" } } : {}),
    }) as AgentView;
  const bridge = agentBridge({
    view: async () => view(false),
    subscribe: (listener) => {
      push = listener;
      return () => {};
    },
    options: async () => {
      reads += 1;
      return {
        ok: true,
        options: {
          options: [
            {
              id: "model",
              name: "Model",
              value: "haiku",
              values: [{ value: "haiku", name: "Haiku" }],
            },
          ],
        },
      };
    },
  });
  const registry = AtomRegistry.make({ initialValues: shellValues(desktopBridge(), bridge) });
  const models = engineModelsAtom(HERE)("claude");
  const stop = registry.subscribe(models, () => {});
  // Read as the agent reports Claude's sign-in.
  await new Promise((turn) => setTimeout(turn, 0));
  const asSignedIn = reads;
  push({ type: "view", view: view(true) });
  push({ type: "view", view: view(false) });
  await new Promise((turn) => setTimeout(turn, 0));
  expect(reads).toBe(asSignedIn);
  expect(AsyncResult.isSuccess(registry.get(models))).toBe(true);
  // Try again reads anew.
  registry.refresh(models);
  await new Promise((turn) => setTimeout(turn, 0));
  expect(reads).toBe(asSignedIn + 1);
  stop();
});
