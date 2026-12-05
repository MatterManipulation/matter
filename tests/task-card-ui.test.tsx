// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import type { GluonRef } from "../src/sdk/gluons.ts";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import { ConversationTranscript } from "../src/ui/conversation/Transcript.tsx";
import { type GluonHost, GluonHostContext } from "../src/ui/gluons/host.ts";
import { conversationHost } from "./bridge-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const photo = { id: "photo", installation: "i-photo", title: "Photo" };
const picture = (id: string): GluonRef => ({ quark: photo, kind: "picture", id, title: id });
const claude = { id: "claude", name: "Claude" };

/** Matter's report that a task the person approved ended, with its card and a picture. */
const done = (id: string, edit: string, at: number): AgentEntry => ({
  kind: "message",
  id,
  at,
  from: { kind: "matter" },
  text: `Matter: task ${id} (Photo: matter_photo_edit) ended; its result follows.`,
  delivery: { state: "accepted", turn: `t${at}` },
  task: {
    id: `task-${id}`,
    owner: { id: "photo", title: "Photo" },
    tool: "matter_photo_edit",
    status: "done",
    card: {
      quark: { id: "photo", title: "Photo" },
      view: "edited",
      title: edit,
      revision: "r1",
      caller: { kind: "matter-agent", address: "matter" },
      call: `call-${id}`,
    },
    gluons: [picture(`${edit} picture`)],
  },
});

/** A gluon host whose items are live, drawing each box by its item. */
const gluons: GluonHost = {
  iconOf: () => "icon.svg",
  onIcons: () => () => {},
  watch(held, listener) {
    listener({ state: "live", title: held.title, needsYou: false });
    return () => {};
  },
  search() {},
  Box: ({ gluon }) => <p>Preview of {gluon.id}</p>,
  open() {},
  turnOn: async () => {},
  retry: async () => {},
};

async function show(entries: AgentEntry[]) {
  const host = conversationHost({ card: (card) => <p>Card of {card.title}</p> });
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider value={host}>
        <GluonHostContext.Provider value={gluons}>
          <ConversationTranscript
            entries={entries}
            requests={[]}
            name="Claude"
            owner={{ kind: "matter" }}
            onOpenLink={() => {}}
            onOpenAttachment={() => {}}
          />
        </GluonHostContext.Provider>
      </ConversationHostContext.Provider>,
    ),
  );
}
const shown = () => container.textContent ?? "";
const press = async (name: string) => {
  const found = [...container.querySelectorAll("button")].find(
    (each) => each.getAttribute("aria-label") === name,
  );
  if (!found) throw new Error(`No ${name} button`);
  await act(async () => found.click());
};

test("after an approval, the newest task's card shows open with its pictures' previews; an older one's stays a line each", async () => {
  await show([
    done("m1", "Crop", 1),
    { kind: "reply", id: "r1", at: 2, turn: "t1", text: "Cropped.", agent: claude },
    done("m2", "Brighten", 3),
  ]);
  expect(shown()).toContain("Card of Brighten");
  expect(shown()).toContain("Preview of Brighten picture");
  expect(shown()).not.toContain("Card of Crop");
  expect(shown()).not.toContain("Preview of Crop picture");
});

test("an older card's preview shows at the person's press, and hides again", async () => {
  await show([
    done("m1", "Crop", 1),
    { kind: "reply", id: "r1", at: 2, turn: "t1", text: "Cropped.", agent: claude },
    done("m2", "Brighten", 3),
  ]);
  await press("Show the preview of Crop picture");
  expect(shown()).toContain("Preview of Crop picture");
  await press("Hide the preview of Crop picture");
  expect(shown()).not.toContain("Preview of Crop picture");
  // The newest's preview shows already, with no way to show it again.
  expect(
    [...container.querySelectorAll("button")].some(
      (each) => each.getAttribute("aria-label") === "Show the preview of Brighten picture",
    ),
  ).toBe(false);
});

test("in a transcript left open, the older card folds as a newer task ends, as a fresh one draws it, and still opens at a press", async () => {
  const crop = done("m1", "Crop", 1);
  const answer: AgentEntry = {
    kind: "reply",
    id: "r1",
    at: 2,
    turn: "t1",
    text: "Cropped.",
    agent: claude,
  };
  await show([crop, answer]);
  expect(shown()).toContain("Card of Crop");
  expect(shown()).toContain("Preview of Crop picture");
  await show([crop, answer, done("m2", "Brighten", 3)]);
  expect(shown()).toContain("Card of Brighten");
  expect(shown()).not.toContain("Card of Crop");
  expect(shown()).not.toContain("Preview of Crop picture");
  const row = [...container.querySelectorAll("button")].find(
    (each) => each.getAttribute("aria-expanded") !== null && each.textContent?.trim() === "Crop",
  );
  if (!row) throw new Error("No Crop row");
  expect(row.getAttribute("aria-expanded")).toBe("false");
  await act(async () => row.click());
  expect(shown()).toContain("Card of Crop");
});
