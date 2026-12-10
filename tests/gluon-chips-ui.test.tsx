// @vitest-environment jsdom
// Held items in a conversation, as a person meets them: chips that open a
// peek, the latest answer's items open as cards, an item beside or large
// drawn there alone.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { type GluonRef, gluonKey } from "../src/sdk/gluons.ts";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import { ConversationTranscript } from "../src/ui/conversation/Transcript.tsx";
import type { QuarkTools } from "../src/ui/conversation/tool-steps.ts";
import { type Beside, BesideContext } from "../src/ui/gluons/beside.ts";
import { type GluonHost, GluonHostContext } from "../src/ui/gluons/host.ts";
import { type Large, LargeContext } from "../src/ui/gluons/large.ts";
import type { GluonShowing } from "../src/ui/gluons/showing.ts";
import { conversationHost, gluonHost } from "./bridge-fixture.ts";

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

const code = { id: "code", installation: "i-code", title: "Code" };
const thread = (id: string, title: string): GluonRef => ({
  quark: code,
  kind: "thread",
  id,
  title,
});
const older = thread("t-old", "Old fix");
const newer = thread("t-new", "New fix");
const sent = thread("t-sent", "The spec");
const claude = { id: "claude", name: "Claude" };

const person = (id: string, at: number, text: string, gluons?: GluonRef[]): AgentEntry => ({
  kind: "message",
  id,
  at,
  from: { kind: "person" },
  text,
  delivery: { state: "accepted", turn: `t${at}` },
  ...(gluons ? { gluons } : {}),
});

/** The person sends an item, the agent answers with one, the person asks
 * again and the agent answers with another: the latest answer is `newer`'s. */
const entries: AgentEntry[] = [
  person("u1", 1, "Look at this", [sent]),
  {
    kind: "tool",
    id: "c1",
    at: 2,
    turn: "t1",
    title: "Fix it",
    status: "completed",
    gluons: [older],
  },
  { kind: "reply", id: "r1", at: 3, turn: "t1", text: "Fixed.", agent: claude },
  { kind: "turn", id: "t1", at: 4, outcome: "completed" },
  person("u2", 5, "And again"),
  { kind: "reply", id: "r2", at: 6, turn: "t2", text: "Fixing again.", agent: claude },
  {
    kind: "tool",
    id: "c2",
    at: 7,
    turn: "t2",
    title: "Fix it",
    status: "completed",
    gluons: [newer],
  },
  { kind: "turn", id: "t2", at: 8, outcome: "completed" },
] as AgentEntry[];

interface Scene {
  entries?: AgentEntry[];
  tools?: QuarkTools;
  standing?: Record<string, GluonShowing>;
  beside?: string;
  large?: string;
}

/** The transcript as a conversation draws it, with beside and large given. */
function show({
  entries: transcript = entries,
  tools,
  standing = {},
  beside: besideNow,
  large: largeNow,
}: Scene = {}) {
  const pressed = { beside: [] as string[], large: [] as string[], retried: [] as string[] };
  const host: GluonHost & { opened: string[] } = {
    ...gluonHost([], standing),
    retry: async (gluon) => void pressed.retried.push(gluon.id),
  };
  const beside: Beside = {
    shown: besideNow,
    open: (gluon) => void pressed.beside.push(gluon.id),
  };
  const large: Large = {
    shown: largeNow,
    open: (gluon) => void pressed.large.push(gluon.id),
  };
  const conversation = conversationHost(
    tools ? { quarks: { tool: tools, icon: () => undefined, senderIcon: () => undefined } } : {},
  );
  const drawn = act(async () =>
    root.render(
      <ConversationHostContext.Provider value={conversation}>
        <GluonHostContext.Provider value={host}>
          <BesideContext.Provider value={beside}>
            <LargeContext.Provider value={large}>
              <ConversationTranscript
                entries={transcript}
                requests={[]}
                name="Claude"
                owner={{ kind: "matter" }}
                onOpenLink={() => {}}
                onOpenAttachment={() => {}}
              />
            </LargeContext.Provider>
          </BesideContext.Provider>
        </GluonHostContext.Provider>
      </ConversationHostContext.Provider>,
    ),
  );
  return { drawn, pressed, opened: host.opened };
}

const buttons = () => [...document.querySelectorAll("button")];
const named = (name: string) => buttons().find((each) => each.getAttribute("aria-label") === name);
/** A chip's press: the button whose words are the item's title and status. */
const chip = (title: string) =>
  buttons().find((each) => each.textContent?.startsWith(title) && each.closest("li"));
const press = async (button: HTMLButtonElement | undefined) => {
  if (!button) throw new Error("No such button");
  await act(async () => button.click());
};
const peek = (title: string) => document.querySelector(`[role="dialog"][aria-label="${title}"]`);
const boxes = (title: string) =>
  [...document.querySelectorAll("p")].filter((each) => each.textContent === `The box of ${title}`)
    .length;

test("the latest answer's item is open with its box and ways; an older answer's and a sent message's are chips", async () => {
  const { drawn, pressed, opened } = show();
  await drawn;
  expect(boxes("New fix")).toBe(1);
  expect(boxes("Old fix")).toBe(0);
  expect(boxes("The spec")).toBe(0);
  // Closed chips open a peek; the open card's chip is its label, pressing nothing.
  expect(chip("Old fix")?.getAttribute("aria-expanded")).toBe("false");
  expect(chip("The spec")?.getAttribute("aria-expanded")).toBe("false");
  expect(chip("New fix")).toBeUndefined();
  await press(named("Open New fix beside"));
  await press(named("Open New fix large"));
  await press(named("Open New fix in Code"));
  expect(pressed).toMatchObject({ beside: ["t-new"], large: ["t-new"] });
  expect(opened).toEqual(["t-new"]);
  // An older item has no ways of its own until its peek opens.
  expect(named("Open Old fix beside")).toBeUndefined();
});

test("a press on a chip opens its peek with the box, and each way goes on from there and closes it", async () => {
  const { drawn, pressed, opened } = show();
  await drawn;
  for (const [way, title] of [
    ["beside", "Old fix"],
    ["large", "Old fix"],
    ["in Code", "The spec"],
  ] as const) {
    await press(chip(title));
    expect(chip(title)?.getAttribute("aria-expanded")).toBe("true");
    expect(peek(title)?.textContent).toContain(`The box of ${title}`);
    await press(named(`Open ${title} ${way}`));
    expect(peek(title)).toBeNull();
    expect(boxes(title)).toBe(0);
  }
  expect(pressed).toMatchObject({ beside: ["t-old"], large: ["t-old"] });
  expect(opened).toEqual(["t-sent"]);
});

test("a press away or Escape puts the peek away", async () => {
  const { drawn } = show();
  await drawn;
  await press(chip("Old fix"));
  expect(peek("Old fix")).not.toBeNull();
  await act(async () => {
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  });
  expect(peek("Old fix")).toBeNull();
  await press(chip("Old fix"));
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  expect(peek("Old fix")).toBeNull();
  expect(chip("Old fix")?.getAttribute("aria-expanded")).toBe("false");
});

test("an item that waits for the person says so on its chip, in its own words or in Matter's", async () => {
  const { drawn } = show({
    standing: {
      "t-old": { state: "live", title: "Old fix", needsYou: true },
      "t-new": { state: "live", title: "New fix", status: "Two changes to keep", needsYou: true },
    },
  });
  await drawn;
  // Open, its box is drawn once and its chip says the owner's words.
  expect(boxes("New fix")).toBe(1);
  expect(container.textContent).toContain("New fixTwo changes to keep");
  expect(container.textContent).not.toContain("New fixWaits for you");
  // Closed, with no words of its owner's, it says Matter's.
  expect(chip("Old fix")?.textContent).toBe("Old fixWaits for you");
});

test("an item beside or large is drawn there alone, and a press on its chip shows it there again", async () => {
  for (const [place, scene] of [
    ["beside", { beside: gluonKey(newer) }],
    ["large", { large: gluonKey(newer) }],
  ] as const) {
    const { drawn, pressed } = show(scene);
    await drawn;
    // The latest answer's card folds to its chip while the item shows elsewhere.
    expect(boxes("New fix")).toBe(0);
    expect(named("Open New fix beside")).toBeUndefined();
    await press(chip("New fix"));
    expect(peek("New fix")).toBeNull();
    expect(pressed[place]).toEqual(["t-new"]);
  }
  // Closed there, it is the latest answer's card again.
  await show().drawn;
  expect(boxes("New fix")).toBe(1);
});

test("an item that failed says why on its chip, and its peek offers Try again; open, the card offers it in place", async () => {
  const failed: GluonShowing = {
    state: "failed",
    message: "Code couldn't say",
    guidance: "Try again in a moment.",
  };
  const { drawn, pressed } = show({ standing: { "t-old": failed, "t-new": failed } });
  await drawn;
  expect(chip("Old fix")?.textContent).toBe("Old fixCode couldn't say");
  await press(chip("Old fix"));
  expect(peek("Old fix")?.textContent).toContain("Try again in a moment.");
  const again = [...(peek("Old fix")?.querySelectorAll("button") ?? [])].find(
    (each) => each.textContent === "Try again",
  );
  await press(again);
  expect(pressed.retried).toEqual(["t-old"]);
  // The open card has no box to draw and no ways in, and offers Try again itself.
  expect(named("Open New fix beside")).toBeUndefined();
  await press(
    buttons().find((each) => each.textContent === "Try again" && !peek("Old fix")?.contains(each)),
  );
  expect(pressed.retried).toEqual(["t-old", "t-new"]);
});

test("a step showing its quark's icon omits the tile on that quark's chip and open card head, while another quark, a failed step, and a sent message keep theirs; the chip button sits outside the row button and both still act", async () => {
  const screens = { id: "screens", installation: "i-screens", title: "Screens" };
  const design = (id: string, title: string): GluonRef => ({
    quark: screens,
    kind: "screen",
    id,
    title,
  });
  const olderDesign = design("s-old", "Chat — Active");
  const latestDesign = design("s-new", "Onboarding");
  const failedDesign = design("s-fail", "Broken draft");
  const cardDesign = design("s-card", "Settings sheet");
  const otherItem = thread("t-other", "Code thread");
  const messageItem = design("s-sent", "Pinned screen");
  const tools: QuarkTools = (name) =>
    name === "matter_screens_show"
      ? { title: "Show a design", quark: "Screens", installation: "i-screens", icon: "screens.svg" }
      : undefined;
  const shownEntries: AgentEntry[] = [
    person("u1", 1, "Review this", [messageItem]),
    {
      kind: "tool",
      id: "c-same",
      at: 2,
      turn: "t1",
      title: "Show a design",
      status: "completed",
      mcp: { server: "matter", tool: "matter_screens_show" },
      output: "Rendered screen v50",
      gluons: [olderDesign, otherItem],
    },
    {
      kind: "tool",
      id: "c-fail",
      at: 3,
      turn: "t1",
      title: "Show a design",
      status: "failed",
      mcp: { server: "matter", tool: "matter_screens_show" },
      gluons: [failedDesign],
    },
    {
      kind: "card",
      id: "cr-old",
      at: 4,
      turn: "t1",
      owner: { id: "screens", title: "Screens" },
      tool: "matter_screens_show",
      gluons: [cardDesign],
    },
    { kind: "reply", id: "r1", at: 5, turn: "t1", text: "Shown.", agent: claude },
    { kind: "turn", id: "t1", at: 6, outcome: "completed" },
    person("u2", 7, "Show the next one"),
    { kind: "reply", id: "r2", at: 8, turn: "t2", text: "Latest.", agent: claude },
    {
      kind: "tool",
      id: "c-latest",
      at: 9,
      turn: "t2",
      title: "Show a design",
      status: "completed",
      mcp: { server: "matter", tool: "matter_screens_show" },
      gluons: [latestDesign],
    },
    { kind: "turn", id: "t2", at: 10, outcome: "completed" },
  ] as AgentEntry[];

  const { drawn } = show({ entries: shownEntries, tools });
  await drawn;

  const entryOf = (id: string) => {
    const node = container.querySelector<HTMLElement>(`[data-entry="${id}"]`);
    if (!node) throw new Error(`Missing entry ${id}`);
    return node;
  };
  const itemOf = (title: string) => {
    const items = [...container.querySelectorAll<HTMLLIElement>("li.matter-gluon-item")];
    const match = items.find((each) => each.textContent?.includes(title));
    if (!match) throw new Error(`Missing gluon item ${title}`);
    return match;
  };

  // (a) Older step owned by Screens holding Screens' item: step shows one icon, chip has no tile.
  const sameStep = entryOf("c-same");
  const sameChip = chip("Chat — Active");
  expect(sameChip).toBeDefined();
  expect(itemOf("Chat — Active").querySelector(".matter-gluon-chip-mark")).toBeNull();
  expect(itemOf("Chat — Active").querySelector(".matter-quark-icon")).toBeNull();

  // (b) An item of another quark under that same step keeps its tile.
  expect(itemOf("Code thread").querySelector(".matter-gluon-chip-mark")).not.toBeNull();
  expect(itemOf("Code thread").querySelector(".matter-quark-icon")).not.toBeNull();
  // Step row's own icon + other quark's tile = 2 quark icons total (not 3).
  expect(sameStep.querySelectorAll(".matter-quark-icon")).toHaveLength(2);

  // (c) Chip button is not inside row button, follows it in tab order, and both still work.
  const rowButton = sameStep.querySelector<HTMLButtonElement>("button.conversation-tool-row");
  if (!rowButton || !sameChip) throw new Error("Missing row or chip button");
  expect(rowButton.contains(sameChip)).toBe(false);
  expect(sameChip.contains(rowButton)).toBe(false);
  expect(rowButton.compareDocumentPosition(sameChip) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(
    0,
  );
  expect(rowButton.getAttribute("aria-expanded")).toBe("false");
  await press(sameChip);
  expect(peek("Chat — Active")).not.toBeNull();
  expect(rowButton.getAttribute("aria-expanded")).toBe("false");
  await press(rowButton);
  expect(rowButton.getAttribute("aria-expanded")).toBe("true");
  expect(sameStep.textContent).toContain("Rendered screen v50");

  // Failed step shows a status mark (no quark icon), so even its own quark's chip keeps its tile.
  expect(itemOf("Broken draft").querySelector(".matter-gluon-chip-mark")).not.toBeNull();

  // CardRow follows the same rule: omits the tile on its own quark's item.
  expect(itemOf("Settings sheet").querySelector(".matter-gluon-chip-mark")).toBeNull();
  expect(entryOf("cr-old").querySelectorAll(".matter-quark-icon")).toHaveLength(1);

  // (d) Latest answer's open card under its own step has no tile in its head.
  const latestStep = entryOf("c-latest");
  expect(boxes("Onboarding")).toBe(1);
  expect(itemOf("Onboarding").querySelector(".matter-gluon-chip-mark")).toBeNull();
  expect(latestStep.querySelectorAll(".matter-quark-icon")).toHaveLength(1);

  // (e) A message's own item keeps its tile.
  expect(itemOf("Pinned screen").querySelector(".matter-gluon-chip-mark")).not.toBeNull();
  expect(itemOf("Pinned screen").querySelector(".matter-quark-icon")).not.toBeNull();
});

test("when a newer answer arrives, the previous latest step keeps its row and list mounted, preserves chip status in the same render, and keeps focus on the row", async () => {
  const screens = { id: "screens", installation: "i-screens", title: "Screens" };
  const design: GluonRef = { quark: screens, kind: "screen", id: "s-51", title: "Chat — Active" };
  const tools: QuarkTools = (name) =>
    name === "matter_screens_show"
      ? { title: "Show a design", quark: "Screens", installation: "i-screens", icon: "screens.svg" }
      : undefined;
  const standing: Record<string, GluonShowing> = {
    "s-51": { state: "live", title: "Chat — Active", status: "Version 51", needsYou: false },
  };
  const firstTurn: AgentEntry[] = [
    person("u1", 1, "Show it"),
    { kind: "reply", id: "r1", at: 2, turn: "t1", text: "Here it is.", agent: claude },
    {
      kind: "tool",
      id: "c1",
      at: 3,
      turn: "t1",
      title: "Show a design",
      status: "completed",
      mcp: { server: "matter", tool: "matter_screens_show" },
      output: "Rendered v51",
      gluons: [design],
    },
    { kind: "turn", id: "t1", at: 4, outcome: "completed" },
  ] as AgentEntry[];
  const withNewer: AgentEntry[] = [
    ...firstTurn,
    person("u2", 5, "Thanks"),
    { kind: "reply", id: "r2", at: 6, turn: "t2", text: "Done.", agent: claude },
    { kind: "turn", id: "t2", at: 7, outcome: "completed" },
  ] as AgentEntry[];

  const listeners = new Map<Element, IntersectionObserverCallback>();
  const originalIO = globalThis.IntersectionObserver;
  class StubObserver {
    private readonly callback: IntersectionObserverCallback;
    constructor(callback: IntersectionObserverCallback) {
      this.callback = callback;
    }
    observe(element: Element) {
      listeners.set(element, this.callback);
    }
    unobserve(element: Element) {
      listeners.delete(element);
    }
    disconnect() {
      for (const [element, callback] of listeners)
        if (callback === this.callback) listeners.delete(element);
    }
  }
  globalThis.IntersectionObserver = StubObserver as unknown as typeof IntersectionObserver;

  try {
    const host = gluonHost([], standing);
    const conversation = conversationHost({
      quarks: { tool: tools, icon: () => undefined, senderIcon: () => undefined },
    });
    const renderTranscript = (transcript: AgentEntry[]) =>
      act(async () =>
        root.render(
          <ConversationHostContext.Provider value={conversation}>
            <GluonHostContext.Provider value={host}>
              <ConversationTranscript
                entries={transcript}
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

    await renderTranscript(firstTurn);
    const step = container.querySelector<HTMLElement>('[data-entry="c1"]');
    const listBefore = step?.querySelector("ul");
    const rowBefore = step?.querySelector<HTMLButtonElement>("button.conversation-tool-row");
    if (!step || !listBefore || !rowBefore) throw new Error("Missing step, list or row");

    // Mark the mounted list visible once, as the browser does while it is on screen.
    await act(async () => {
      listeners.get(listBefore)?.(
        [{ isIntersecting: true, target: listBefore } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });
    expect(boxes("Chat — Active")).toBe(1);
    expect(step.textContent).toContain("Version 51");

    rowBefore.focus();
    expect(document.activeElement).toBe(rowBefore);

    // Flip LatestAnswer by appending a newer answer in the same tree without firing any new IO.
    await renderTranscript(withNewer);
    expect(step.querySelector("ul")).toBe(listBefore);
    expect(step.querySelector("button.conversation-tool-row")).toBe(rowBefore);
    expect(document.activeElement).toBe(rowBefore);
    expect(boxes("Chat — Active")).toBe(0);
    const chipButton = chip("Chat — Active");
    expect(chipButton?.textContent).toBe("Chat — ActiveVersion 51");
    expect(chipButton?.closest(".matter-gluon-chip")?.getAttribute("data-state")).toBe("live");
  } finally {
    globalThis.IntersectionObserver = originalIO;
  }
});

test("a step with its own card and an item keeps the card before the item without a wrapper across latest-to-older transitions", async () => {
  const screens = { id: "screens", installation: "i-screens", title: "Screens" };
  const design: GluonRef = { quark: screens, kind: "screen", id: "s-card", title: "Chat — Active" };
  const tools: QuarkTools = (name) =>
    name === "matter_screens_show"
      ? { title: "Show a design", quark: "Screens", installation: "i-screens", icon: "screens.svg" }
      : undefined;
  const firstTurn: AgentEntry[] = [
    person("u1", 1, "Show it"),
    { kind: "reply", id: "r1", at: 2, turn: "t1", text: "Here it is.", agent: claude },
    {
      kind: "tool",
      id: "c-card",
      at: 3,
      turn: "t1",
      title: "Show a design",
      status: "completed",
      mcp: { server: "matter", tool: "matter_screens_show" },
      card: {
        quark: { id: "screens", title: "Screens" },
        view: "preview",
        revision: "r1",
        caller: { kind: "matter-agent", address: "matter" },
        call: "c-card",
      },
      gluons: [design],
    },
    { kind: "turn", id: "t1", at: 4, outcome: "completed" },
  ] as AgentEntry[];
  const withNewer: AgentEntry[] = [
    ...firstTurn,
    person("u2", 5, "Thanks"),
    { kind: "reply", id: "r2", at: 6, turn: "t2", text: "Done.", agent: claude },
    { kind: "turn", id: "t2", at: 7, outcome: "completed" },
  ] as AgentEntry[];

  const host = gluonHost();
  const conversation = conversationHost({
    card: () => <p>Quark card</p>,
    quarks: { tool: tools, icon: () => undefined, senderIcon: () => undefined },
  });
  const renderTranscript = (transcript: AgentEntry[]) =>
    act(async () =>
      root.render(
        <ConversationHostContext.Provider value={conversation}>
          <GluonHostContext.Provider value={host}>
            <ConversationTranscript
              entries={transcript}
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

  // (1) Latest answer: card comes before the item's preview, with no wrapper, and one icon.
  await renderTranscript(firstTurn);
  const step = container.querySelector<HTMLElement>('[data-entry="c-card"]');
  const cardEl = step?.querySelector(".conversation-card");
  const heldEl = step?.querySelector(".conversation-held");
  const listBefore = step?.querySelector("ul");
  if (!step || !cardEl || !heldEl || !listBefore) throw new Error("Missing card or held list");
  expect(step.querySelector(".conversation-tool-head")).toBeNull();
  expect(cardEl.compareDocumentPosition(heldEl) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  expect(boxes("Chat — Active")).toBe(1);
  expect(heldEl.querySelector(".matter-gluon-chip-mark")).toBeNull();

  // (2) Older answer: same order, chip under the card, no wrapper, same list DOM node.
  await renderTranscript(withNewer);
  expect(step.querySelector(".conversation-tool-head")).toBeNull();
  const cardAfter = step.querySelector(".conversation-card");
  const heldAfter = step.querySelector(".conversation-held");
  if (!cardAfter || !heldAfter) throw new Error("Missing card or held list after switch");
  expect(cardAfter.compareDocumentPosition(heldAfter) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(
    0,
  );
  expect(step.querySelector("ul")).toBe(listBefore);
  expect(boxes("Chat — Active")).toBe(0);
  expect(heldAfter.querySelector(".matter-gluon-chip-mark")).toBeNull();
});
