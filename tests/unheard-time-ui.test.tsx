// @vitest-environment jsdom

// While a helper's computer isn't heard, nothing counts its time as if it
// worked: its row on this computer, and its own column drawn from that
// computer while that computer is away.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { Unheard } from "../src/sdk/agent-entries.ts";
import { ComputerAwayContext } from "../src/ui/conversation/away.ts";
import { SubagentTook } from "../src/ui/conversation/SubagentRows.tsx";
import { TurnFold } from "../src/ui/conversation/TurnFold.tsx";
import type { ConversationTool as ToolEntry } from "../src/ui/conversation/types.ts";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const MAC = {
  id: "0d9c3a4e-8f5b-4c1d-9a2e-6b7f8c9d0e1f",
  name: "Mac",
  device: "7c1f2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b",
};
const far = (unheard?: Unheard) =>
  ({
    kind: "tool",
    id: "fake-1:sa1",
    at: Date.now() - 15_000,
    turn: "t1",
    title: "Fix the build",
    status: "in_progress",
    subagent: {
      helper: { helper: "a".repeat(32), on: MAC },
      description: "Fix the build",
      runs: { engine: "codex" },
      state: "running",
      ...(unheard ? { unheard } : {}),
    },
  }) as unknown as ToolEntry;

test("a row whose computer isn't heard counts no time; heard, it counts", async () => {
  await act(async () => root.render(<SubagentTook call={far("unreachable")} />));
  expect(container.textContent).toBe("");
  await act(async () => root.render(<SubagentTook call={far()} />));
  expect(container.textContent).toMatch(/\d+s/);
});

test("its column, drawn from a computer that is away, says it works without counting", async () => {
  const fold = (away: boolean) => (
    <ComputerAwayContext value={away}>
      <TurnFold id="t1" live since={Date.now() - 15_000} />
    </ComputerAwayContext>
  );
  await act(async () => root.render(fold(false)));
  expect(container.textContent).toContain("Working for");
  await act(async () => root.render(fold(true)));
  expect(container.textContent).toContain("Working");
  expect(container.textContent).not.toContain("Working for");
});
