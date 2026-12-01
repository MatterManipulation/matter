// @vitest-environment jsdom
// A quark's or another agent's message shows what came with it as a
// person's message does, and never Matter's frame for the engine.
import { GluonHostContext } from "@matter/ui/host";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { ConversationTranscript } from "../src/ui/conversation/Transcript.tsx";
import { gluonHost } from "./bridge-fixture.ts";
import { layoutStubs } from "./message-box-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  layoutStubs();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
const ignore = () => {};

test("a quark's message passed on from an agent draws its files and gluons as a person's, and opens to its words alone", async () => {
  const board = {
    quark: { id: "board", installation: "i-board", title: "Board" },
    kind: "card",
    id: "c-1",
    title: "Launch",
  };
  const message: AgentEntry = {
    kind: "message",
    id: "m1",
    at: 1,
    from: { kind: "quark" },
    quark: { id: "code", title: "Code" },
    writer: 'the "Code" quark\'s agent "Reviewer"',
    text: "Look at these",
    delivery: { state: "accepted", turn: "t1" },
    context: [
      { kind: "file", path: "/work/shop/plan.md", title: "shop/plan.md" },
      { kind: "file", path: "/work/shop/notes.md", title: "shop/notes.md" },
    ],
    gluons: [board],
  };
  const host = gluonHost([], {
    "c-1": { state: "live", title: "Launch", status: "Open", needsYou: false },
  });
  await act(async () =>
    root.render(
      <GluonHostContext.Provider value={host}>
        <ConversationTranscript
          entries={[message]}
          name="Claude"
          onOpenLink={ignore}
          onOpenAttachment={ignore}
        />
      </GluonHostContext.Provider>,
    ),
  );
  const row = container.querySelector('section[aria-label^="From"]');
  if (!row) throw new Error("No message row");
  const items = row.querySelector('[aria-label="Quotes, files and links"]');
  expect([...(items?.querySelectorAll("li") ?? [])].map((item) => item.textContent)).toEqual([
    "shop/plan.md",
    "shop/notes.md",
  ]);
  expect(row.querySelector('[aria-label="Gluons"]')?.textContent).toContain("Launch");
  expect(row.textContent).not.toContain("Matter adds");
  expect(row.textContent).not.toContain("<context>");
  // Opened, it reads the sender's words.
  const line = [...row.querySelectorAll<HTMLButtonElement>("button")].find((each) =>
    each.textContent?.includes("Look at these"),
  );
  if (line) await act(async () => line.click());
  expect(row.textContent).toContain("Look at these");
  expect(row.textContent).not.toContain("Matter adds");
});
