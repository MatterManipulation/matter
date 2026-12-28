// @vitest-environment jsdom
// A window whose computer goes away and comes back, as the Mac's own window
// draws the Studio's: it stays on its last drawing, says so after two seconds,
// refuses what is asked of the Studio at once, and on its return goes on in
// the same place over the new connection. The page is told as the reach
// tells it (`reach.test.ts` and `kept-away-door.test.ts` see the reach and
// the door do so over real sockets, which jsdom can't hold).
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { QuarkWindowContext } from "@matter/ui/host";
import * as Schema from "effect/Schema";
import { act, useContext, useEffect, useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { QuarkAgentWaiting } from "../src/agent/bridge.ts";
import { connections } from "../src/renderer/connections.ts";
import { didntAnswer } from "../src/renderer/reach.ts";
import { factsAtom } from "../src/renderer/shell/computers.ts";
import { connectionsAtom } from "../src/renderer/shell/registry.tsx";
import { started } from "../src/renderer/window-area.ts";
import type { QuarkUiModule } from "../src/sdk/contracts.ts";
import { problemOf } from "../src/sdk/errors.ts";
import { defineUi } from "../src/sdk/ui.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";
import { keptDraft } from "../src/ui/conversation/kept-drafts.ts";
import { forgetLostAnswers } from "../src/ui/conversation/lost-answers.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { WAIT_HELD_MS } from "../src/ui/shown-wait.ts";
import { INSTALLED, sessionOn, viewOf } from "./agent-store-fixture.tsx";
import {
  backAgain,
  drawStudio,
  goneAway,
  macRoster,
  registry,
  STUDIO,
  type Studio,
  settle,
  theStudio,
  withConversation,
} from "./away-studio.tsx";
import { messageBox, press, writeIn } from "./message-box-fixture.ts";
import { container, rootPerTest } from "./page-root.ts";
import { board as quark } from "./spans-fixture.tsx";
import { quarkWindow } from "./window-fixture.ts";

/** Each time Board's view was mounted: drawn anew, it would count again. */
let mounts = 0;
/** Each run port Board's view was drawn on: bound anew, there would be two. */
const ports = new Set<unknown>();
const views = defineViews({ board: { title: "Board", params: Schema.Struct({}) } });
/** Board's view: what it last heard of a press, from its run's port. */
function BoardView() {
  const port = useContext(QuarkWindowContext);
  ports.add(port);
  const [said, setSaid] = useState("nothing yet");
  useEffect(() => {
    mounts += 1;
  }, []);
  const mark = async () => {
    const result = await port?.call("board", "mark", {}, new AbortController().signal);
    setSaid(result?.ok ? "marked" : (result?.error.code ?? "failed"));
  };
  return (
    <div>
      <p>The board</p>
      <button type="button" onClick={() => void mark()}>
        Mark it
      </button>
      <output aria-label="Board said">{said}</output>
    </div>
  );
}
const boardUi: QuarkUiModule = { default: defineUi({ views, components: { board: BoardView } }) };
const board = quark("board-studio", {
  manifest: { views: viewsManifest(views) },
  source: { kind: "folder", path: "/quarks/board" },
  rendererUrl: "/quarks/board/ui.js?revision=r1",
});

/** Board's builder on the Studio, asking what `asks` says. */
const builder = (asks: Partial<QuarkAgentWaiting>): QuarkAgentWaiting => ({
  owner: { kind: "quark", installation: "board-studio", key: "builder", record: "life-1" },
  quark: { id: "board", title: "Board" },
  name: "Builder",
  approvals: [],
  questions: [],
  ...asks,
});
const naming = {
  id: "name",
  askedAt: 1,
  kind: "form" as const,
  message: "What should the board be called?",
  fields: [{ key: "name", title: "Name", required: true, kind: "text" as const }],
};

beforeEach(() => {
  localStorage.clear();
  forgetConversations();
  forgetLostAnswers();
  mounts = 0;
  ports.clear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});
rootPerTest();

/** Time passing on the page's clock. */
const pass = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

/** Board's window and Matter's conversation, both on the Studio. */
const BOTH = withConversation([quarkWindow("board", 1, STUDIO.id)]);
const draw = (studio: Studio, area = BOTH, roster = macRoster()) =>
  drawStudio(studio, area, roster, async () => boardUi);

const windowWith = (selector: string) =>
  [...container.querySelectorAll<HTMLElement>('[role="dialog"]')].find((each) =>
    each.querySelector(selector),
  );
const boardWindow = () => windowWith(".quark-window");
const conversationWindow = () => windowWith(".conversation-window");
const button = (scope: ParentNode | undefined, label: string) =>
  [...(scope?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (each) => each.getAttribute("aria-label") === label || each.textContent === label,
  );
/** Each message waiting to send, as its row reads: its words, then its line. */
const waitingRows = () =>
  [...container.querySelectorAll<HTMLElement>(".conversation-waiting-message")].map(
    (row) =>
      `${row.querySelector(".conversation-waiting-text")?.textContent}|${row.querySelector(".conversation-waiting-line")?.textContent}`,
  );
const awayLines = () =>
  [...container.querySelectorAll<HTMLElement>("[data-away-status]:not([data-leaving])")].map(
    (each) => each.textContent,
  );
const AWAY = "Not reachableTry now";

test("a window whose computer goes away stays as it was drawn; after two seconds its header badge says so; what is asked of it then is refused at once, and a message goes back into the box", async () => {
  const studio = theStudio([board]);
  await draw(studio);
  expect(boardWindow()?.textContent).toContain("The board");
  expect(conversationWindow()?.textContent).toContain("The plan is ready");
  expect(mounts).toBe(1);

  // Sent as the socket was given up, before the page drew it: surely not
  // sent, so back into the box whole, with why, and never "May not have reached".
  const box = await messageBox(conversationWindow() ?? container, "Message Matter");
  await writeIn(box, "Half a thought");
  studio.retire();
  await press(box, "Enter");
  await settle();
  expect(box.value).toBe("Half a thought");
  expect(conversationWindow()?.textContent).toContain("studio isn't reachable. Nothing was sent.");
  expect(conversationWindow()?.textContent).not.toContain("May not have reached");
  expect(studio.conversation.asked.filter((each) => each.op === "send")).toEqual([]);

  // Away: every window stays on its last drawing, nothing drawn anew.
  await goneAway(studio);
  expect(boardWindow()?.textContent).toContain("The board");
  expect(conversationWindow()?.textContent).toContain("The plan is ready");
  expect(mounts).toBe(1);
  // A moment's drop says nothing; two seconds of one say so in the header chrome.
  await pass(1_999);
  expect(awayLines()).toEqual([]);
  await pass(1);
  expect(awayLines()).toEqual([AWAY, AWAY]);
  // Polite live region announces the status once without moving focus.
  expect(boardWindow()?.querySelector('[aria-live="polite"]')?.textContent).toBe(
    "studio isn't reachable.",
  );
  // Board's press is refused at once, as surely not sent.
  await act(async () => button(boardWindow(), "Mark it")?.click());
  await settle();
  expect(boardWindow()?.querySelector('[aria-label="Board said"]')?.textContent).toBe(
    "COMPUTER_AWAY",
  );
  expect(studio.calls).toEqual([]);
  // Sent while away, it waits for the Studio, never sent.
  await writeIn(box, "Half a thought, and more");
  await press(box, "Enter");
  expect(box.value).toBe("");
  expect(waitingRows()).toEqual(["Half a thought, and more|Waits for studio"]);
  expect(studio.conversation.asked.filter((each) => each.op === "send")).toEqual([]);
});

test("back, the same windows go on over the new connection: nothing drawn anew, no Starting between, and what is asked reaches it", async () => {
  const studio = theStudio([board]);
  await draw(studio);
  const box = await messageBox(conversationWindow() ?? container, "Message Matter");
  await goneAway(studio);
  await pass(2_000);
  const before = studio.snapshots();
  const seen: string[] = [];
  const watching = new MutationObserver(() => seen.push(container.textContent ?? ""));
  watching.observe(container, { subtree: true, childList: true, characterData: true });
  await backAgain(studio);
  watching.disconnect();
  expect(seen.some((text) => text.includes("Starting Board"))).toBe(false);
  // Its line, just shown, stays its minimum, then goes.
  await pass(WAIT_HELD_MS);
  expect(awayLines()).toEqual([]);
  expect(mounts).toBe(1);
  // The run's one port, which took the new bridge.
  expect(ports.size).toBe(1);
  expect(boardWindow()?.textContent).toContain("The board");
  // Matter's conversation is the same one, its box the same element.
  expect(await messageBox(conversationWindow() ?? container, "Message Matter")).toBe(box);
  // The conversation is read again over the new connection, its rows kept meanwhile.
  expect(studio.snapshots()).toBeGreaterThan(before);
  expect(conversationWindow()?.textContent).toContain("The plan is ready");
  // Board's run is bound over the new bridge: its press reaches the Studio.
  await act(async () => button(boardWindow(), "Mark it")?.click());
  await settle();
  expect(studio.calls).toEqual(["mark"]);
  expect(boardWindow()?.querySelector('[aria-label="Board said"]')?.textContent).toBe("marked");
});

const card = () =>
  document.querySelector<HTMLElement>('[role="dialog"][aria-label="Waiting for you"]');
const nameField = () => card()?.querySelector<HTMLInputElement>("input");
const typeName = (text: string) =>
  act(async () => {
    const field = nameField();
    if (!field) throw new Error("No field on the card");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

test("a card's half-typed answer stays through a drop, its Send waiting; back, it sends while that question still waits there", async () => {
  const studio = theStudio([board]);
  await draw(studio, started([quarkWindow("board", 1, STUDIO.id)]));
  await studio.asks([builder({ questions: [naming] })]);
  await pass(700);
  await typeName("Spring");
  expect(button(card() ?? undefined, "Send")?.disabled).toBe(false);
  await goneAway(studio);
  // His words stay, and nothing can answer meanwhile.
  expect(nameField()?.value).toBe("Spring");
  expect(button(card() ?? undefined, "Send")?.disabled).toBe(true);
  await typeName("Spring board");
  // Back, the Studio still asks: the same card, his words, and Send.
  await backAgain(studio);
  await pass(700);
  expect(nameField()?.value).toBe("Spring board");
  expect(button(card() ?? undefined, "Send")?.disabled).toBe(false);
});

test("a card whose question was answered elsewhere meanwhile is gone once its computer is back, and never answers it again", async () => {
  const studio = theStudio([board]);
  await draw(studio, started([quarkWindow("board", 1, STUDIO.id)]));
  await studio.asks([builder({ questions: [naming] })]);
  await pass(700);
  await typeName("Spring");
  await goneAway(studio);
  expect(card()).not.toBeNull();
  // Answered on the Studio itself while this page was away.
  await studio.asks([]);
  await backAgain(studio);
  expect(card()).toBeNull();
});

/** A send that was on its way as the Studio's socket was given up: the page
 * marks the Studio away, then the send hears it wasn't answered. */
async function lostOnItsWay(studio: Studio, words: string) {
  let lose: (() => void) | undefined;
  studio.conversation.answer = () =>
    new Promise((done) => {
      lose = () => done({ ok: false, problem: problemOf(didntAnswer(STUDIO)) });
    });
  await draw(studio);
  const box = await messageBox(conversationWindow() ?? container, "Message Matter");
  await writeIn(box, words);
  await press(box, "Enter");
  await settle();
  await goneAway(studio);
  await act(async () => lose?.());
  await settle();
  studio.conversation.answer = async () => ({ ok: true });
  return box;
}
const alerts = () =>
  [...(conversationWindow()?.querySelectorAll<HTMLElement>('[role="alert"]') ?? [])].map(
    (each) => each.textContent,
  );

test("a message the Studio didn't answer waits for it, as waiting and not failed, and back it goes again by itself under the same ID", async () => {
  const studio = theStudio([board]);
  await lostOnItsWay(studio, "Ship it");
  expect(sends(studio)).toHaveLength(1);
  // It may be there: nothing takes it back into the box or away.
  expect(waitingRows()).toEqual(["Ship it|Waits for studio"]);
  expect(waitingAct("Edit")).toBeUndefined();
  expect(waitingAct("Remove")).toBeUndefined();
  expect(alerts().join()).not.toContain("didn't answer");
  await backAgain(studio);
  await settle();
  expect(sends(studio)).toHaveLength(2);
  expect(sends(studio)[1]).toEqual(sends(studio)[0]);
  expect(waitingRows()).toEqual([]);
});

test("a message the Studio didn't answer that its conversation holds once read again is sent, and nothing sends it again", async () => {
  const studio = theStudio([board]);
  await lostOnItsWay(studio, "Ship it");
  const [sent] = sends(studio);
  studio.conversation.entries([
    {
      kind: "user",
      id: (sent as { id: string }).id,
      at: Date.now(),
      text: "Ship it",
      delivery: { state: "accepted", turn: "t2" },
    },
  ]);
  await backAgain(studio);
  await settle();
  expect(sends(studio)).toEqual([sent]);
  expect(waitingRows()).toEqual([]);
  expect(alerts().join()).not.toContain("didn't answer");
});

/** The person's words sent from Matter's box while the Studio is away. */
async function typedAway(studio: Studio, words: string) {
  await draw(studio);
  await goneAway(studio);
  const box = await messageBox(conversationWindow() ?? container, "Message Matter");
  await writeIn(box, words);
  await press(box, "Enter");
  return box;
}
/** One of a waiting row's acts, by its words. */
const waitingAct = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>(".conversation-waiting-message button")].find(
    (each) => each.textContent === label,
  );
const sends = (studio: Studio) => studio.conversation.asked.filter((each) => each.op === "send");

test("back, read again and in front, with nothing new: it goes by itself, once, under its own ID", async () => {
  const studio = theStudio([board]);
  await typedAway(studio, "Ship it");
  await backAgain(studio);
  await settle();
  expect(sends(studio)).toHaveLength(1);
  const [sent] = sends(studio);
  // The journal holds it: it leaves the outbox, and nothing sends it again.
  studio.conversation.entries([
    {
      kind: "user",
      id: "any",
      at: Date.now(),
      text: "Ship it",
      delivery: { state: "accepted", turn: "t2" },
    },
  ]);
  await settle();
  expect(waitingRows()).toEqual([]);
  await goneAway(studio);
  await backAgain(studio);
  await settle();
  expect(sends(studio)).toEqual([sent]);
});

test("back after another device's message came meanwhile: it waits for the person, saying how long, with Send, Edit and Remove", async () => {
  const studio = theStudio([board]);
  const box = await typedAway(studio, "Ship it");
  // On the Studio meanwhile, as another device made it.
  studio.conversation.entries([
    {
      kind: "user",
      id: "other",
      at: 5,
      text: "From the laptop",
      delivery: { state: "accepted", turn: "t3" },
    },
  ]);
  await backAgain(studio);
  await settle();
  expect(sends(studio)).toEqual([]);
  const [row] = waitingRows();
  expect(row).toMatch(
    /^Ship it\|Waited .+\. The conversation went on meanwhile, so it wasn't sent\.$/,
  );
  const acts = () =>
    [...container.querySelectorAll(".conversation-waiting-message button")].map(
      (each) => each.textContent,
    );
  expect(acts()).toEqual(["Send", "Edit", "Remove"]);
  // Edit: back into the box whole, waiting no more.
  await act(async () => waitingAct("Edit")?.click());
  await settle();
  expect(box.value).toBe("Ship it");
  expect(waitingRows()).toEqual([]);
  expect(sends(studio)).toEqual([]);
});

/** What the page said in its toasts. */
const toasts = async () => {
  // Sonner draws a toast on its next tick.
  await pass(50);
  return [...document.querySelectorAll("[data-sonner-toast]")].map(
    (each) => each.textContent ?? "",
  );
};

test("the Studio removed here by another way: its waiting message goes back into its box, unsent, and the page says so", async () => {
  const studio = theStudio([board]);
  const roster = macRoster();
  await draw(studio, BOTH, roster);
  await goneAway(studio);
  const box = await messageBox(conversationWindow() ?? container, "Message Matter");
  await writeIn(box, "Ship it");
  await press(box, "Enter");
  await roster.removed();
  await settle();
  expect(keptDraft(STUDIO.id, { kind: "matter" }).text).toBe("Ship it");
  expect((await toasts()).join(" ")).toContain(
    "studio was removed: your message waiting for it is back in its box, not sent.",
  );
  expect(sends(studio)).toEqual([]);
});

test("the Studio ending this device's way in: its waiting message goes back into its box, unsent, and the page says so", async () => {
  const studio = theStudio([board]);
  const box = await typedAway(studio, "Ship it");
  await act(async () => {
    registry?.update(connectionsAtom, ({ here }) => connections(here, []));
    registry?.set(factsAtom, { [STUDIO.id]: { reach: { kind: "unpaired" } } });
  });
  await settle();
  expect(keptDraft(STUDIO.id, { kind: "matter" }).text).toBe("Ship it");
  expect((await toasts()).join(" ")).toContain(
    "studio no longer lets this device in: your message waiting for it is back in its box, not sent.",
  );
  expect(box.value === "Ship it" || sends(studio).length === 0).toBe(true);
});

test("Matter's tools lost to a conversation show above its box with Reconnect", async () => {
  const studio = theStudio([board]);
  const withToolsProblem = viewOf({
    engines: {
      claude: INSTALLED,
      codex: INSTALLED,
      opencode: INSTALLED,
      pi: INSTALLED,
      antigravity: INSTALLED,
    },
    session: {
      ...sessionOn("claude"),
      toolsLost: true,
    },
  });
  studio.conversation.view(withToolsProblem);
  await draw(studio);
  expect(conversationWindow()?.textContent).toContain(
    "Matter's tools aren't reaching this conversation.",
  );
  expect(
    [...(conversationWindow()?.querySelectorAll("button") ?? [])].some(
      (b) => b.textContent === "Reconnect",
    ),
  ).toBe(true);
});
