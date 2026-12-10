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
  standing?: Record<string, GluonShowing>;
  beside?: string;
  large?: string;
}

/** The transcript as a conversation draws it, with beside and large given. */
function show({ standing = {}, beside: besideNow, large: largeNow }: Scene = {}) {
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
  const drawn = act(async () =>
    root.render(
      <ConversationHostContext.Provider value={conversationHost()}>
        <GluonHostContext.Provider value={host}>
          <BesideContext.Provider value={beside}>
            <LargeContext.Provider value={large}>
              <ConversationTranscript
                entries={entries}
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
