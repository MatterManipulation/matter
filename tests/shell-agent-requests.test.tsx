import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, test } from "vitest";
import type { AgentEvent } from "../src/agent/bridge.ts";
import type { AgentView } from "../src/agent/view.ts";
import { engineModelsAtom } from "../src/renderer/shell/agent.ts";
import { shellValues } from "../src/renderer/shell/registry.tsx";
import { agentBridge, desktopBridge } from "./bridge-fixture.ts";
import { HERE } from "./window-fixture.ts";

test("an engine's models are read once per sign-in, not again on every change to the agent's view", async () => {
  let push = (_: AgentEvent) => {};
  let reads = 0;
  const view = (running: boolean, version = "1"): AgentView =>
    ({
      engines: {
        claude: { install: { state: "installed", version }, signIn: { state: "idle" } },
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
  // A new program version, even under the same sign-in, offers its own models.
  push({ type: "view", view: view(false, "2") });
  await new Promise((turn) => setTimeout(turn, 0));
  expect(reads).toBe(asSignedIn + 2);
  stop();
});
