// @vitest-environment jsdom
// What waits for the person out of view: the pill over the conversation's
// end says how many and which way, and takes them there.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { type GluonRef, gluonKey } from "../src/sdk/gluons.ts";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import { ConversationTranscript } from "../src/ui/conversation/Transcript.tsx";
import { BesideContext } from "../src/ui/gluons/beside.ts";
import { type GluonHost, GluonHostContext } from "../src/ui/gluons/host.ts";
import { LargeContext } from "../src/ui/gluons/large.ts";
import type { GluonShowing } from "../src/ui/gluons/showing.ts";
import { Icon } from "../src/ui/icons.tsx";
import { conversationHost, gluonHost } from "./bridge-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

/** Each list's observer, by the row it is drawn in. */
const observers = new Map<string, IntersectionObserverCallback>();
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  observers.clear();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private tell: IntersectionObserverCallback) {}
      observe(target: Element) {
        const row = target.closest("[data-row]")?.getAttribute("data-row");
        if (row) observers.set(row, this.tell);
      }
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const code = { id: "code", installation: "i-code", title: "Code" };
const thread = (id: string, title: string): GluonRef => ({
  quark: code,
  kind: "thread",
  id,
  title,
});
const asks = thread("t-asks", "Release notes");
const other = thread("t-other", "Logo");
const quiet = thread("t-quiet", "Checkout");
const claude = { id: "claude", name: "Claude" };
const person = (id: string, at: number, gluons: GluonRef[]): AgentEntry => ({
  kind: "message",
  id,
  at,
  from: { kind: "person" },
  text: `Message ${id}`,
  delivery: { state: "accepted", turn: `t${at}` },
  gluons,
});
const call = (id: string, at: number, turn: string, gluons: GluonRef[]): AgentEntry =>
  ({ kind: "tool", id, at, turn, title: "Look", status: "completed", gluons }) as AgentEntry;

/** Matter's page as the lists meet it: each item answers as `say` has it
 * now, and says so again to every watch at `answer`. */
function host() {
  const say = new Map<string, GluonShowing>();
  const watching = new Map<string, Set<(showing: GluonShowing) => void>>();
  const live: GluonHost = {
    ...gluonHost(),
    watch(gluon, listener) {
      const all = watching.get(gluon.id) ?? new Set();
      watching.set(gluon.id, all.add(listener));
      listener(say.get(gluon.id) ?? { state: "live", title: gluon.title, needsYou: false });
      return () => void all.delete(listener);
    },
  };
  const answer = (gluon: GluonRef, needsYou: boolean) =>
    act(async () => {
      const showing: GluonShowing = { state: "live", title: gluon.title, needsYou };
      say.set(gluon.id, showing);
      for (const listener of watching.get(gluon.id) ?? []) listener(showing);
    });
  const watched = (gluon: GluonRef) => watching.get(gluon.id)?.size ?? 0;
  return { live, answer, watched };
}

function show(
  entries: AgentEntry[],
  gluons: GluonHost,
  { beside, large }: { beside?: string; large?: string } = {},
) {
  return act(async () =>
    root.render(
      <ConversationHostContext.Provider value={conversationHost()}>
        <GluonHostContext.Provider value={gluons}>
          <BesideContext.Provider value={{ shown: beside, open: () => {} }}>
            <LargeContext.Provider value={{ shown: large, open: () => {} }}>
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
}

/** The list in `row` comes on screen or leaves it. */
const see = (row: string, onScreen: boolean) =>
  act(async () => {
    const tell = observers.get(row);
    const list = container.querySelector(`[data-row="${row}"] ul`);
    if (!tell || !list) throw new Error(`No list in ${row}`);
    tell(
      [{ isIntersecting: onScreen, target: list } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    );
  });
/** Where the list in `row` is laid out, against the view at 0 to 400. */
const place = (row: string, top: number) => {
  const view = container.querySelector<HTMLElement>(".conversation-transcript");
  const list = container.querySelector<HTMLElement>(`[data-row="${row}"] ul`);
  if (!view || !list) throw new Error(`No list in ${row}`);
  vi.spyOn(view, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 400));
  vi.spyOn(list, "getBoundingClientRect").mockReturnValue(new DOMRect(0, top, 600, 30));
  Object.defineProperty(list, "offsetTop", { value: top + 1000, configurable: true });
};
const pill = () => container.querySelector<HTMLButtonElement>(".conversation-latest");
const chevron = (name: "chevronUp" | "chevronDown") =>
  renderToStaticMarkup(<Icon name={name} />).replace(/^<svg[^>]*>|<\/svg>$/g, "");

test("an item that waits out of view puts how many in the pill's place, pointing to it; a press brings it into view and the pill goes", async () => {
  const { live, answer } = host();
  await show(
    [
      person("u1", 1, [asks]),
      { kind: "reply", id: "r1", at: 2, turn: "t1", text: "Seen.", agent: claude },
      call("c1", 3, "t1", [quiet]),
    ] as AgentEntry[],
    live,
  );
  await see("u1", true);
  await see("c1", true);
  await answer(asks, true);
  // On screen, nothing more shows.
  expect(pill()).toBeNull();
  place("u1", -300);
  await see("u1", false);
  expect(pill()?.textContent).toBe("1 waits for you");
  expect(pill()?.hasAttribute("data-waits")).toBe(true);
  expect(pill()?.querySelector("svg")?.innerHTML).toBe(chevron("chevronUp"));
  const view = container.querySelector<HTMLElement>(".conversation-transcript");
  await act(async () => pill()?.click());
  expect(view?.scrollTop).toBe(700);
  await see("u1", true);
  expect(pill()?.textContent ?? "").not.toContain("waits for you");
});

test("an item counts once however many lists hold it, the nearest list is where the pill points, and two items say so", async () => {
  const { live, answer } = host();
  await show(
    [person("u1", 1, [asks]), person("u2", 2, [asks, other]), call("c1", 3, "t2", [quiet])],
    live,
  );
  for (const row of ["u1", "u2", "c1"]) await see(row, true);
  await answer(asks, true);
  place("u1", -500);
  place("u2", 600);
  await see("u1", false);
  // Still on screen in another message, it doesn't count.
  expect(pill()?.textContent ?? "").not.toContain("wait");
  await see("u2", false);
  expect(pill()?.textContent).toBe("1 waits for you");
  expect(pill()?.querySelector("svg")?.innerHTML).toBe(chevron("chevronDown"));
  await answer(other, true);
  expect(pill()?.textContent).toBe("2 wait for you");
});

test("an item shown beside or large does not count", async () => {
  for (const shown of [{ beside: gluonKey(asks) }, { large: gluonKey(asks) }]) {
    const { live, answer } = host();
    await show([person("u1", 1, [asks]), call("c1", 2, "t1", [quiet])], live, shown);
    await see("u1", true);
    await answer(asks, true);
    await see("u1", false);
    expect(pill()?.textContent ?? "").not.toContain("wait");
    await act(async () => root.render(null));
  }
});

test("a list whose item waits keeps watching off screen, so the pill clears as it is answered elsewhere; then it stops, as any other list does off screen", async () => {
  const { live, answer, watched } = host();
  await show([person("u1", 1, [asks]), person("u2", 2, [quiet]), call("c1", 3, "t2", [])], live);
  await see("u1", true);
  await see("u2", true);
  await answer(asks, true);
  await see("u1", false);
  await see("u2", false);
  expect(watched(asks)).toBe(1);
  expect(watched(quiet)).toBe(0);
  expect(pill()?.textContent).toBe("1 waits for you");
  await answer(asks, false);
  expect(pill()?.textContent ?? "").not.toContain("wait");
  expect(watched(asks)).toBe(0);
});

test("a list that goes takes what it told with it", async () => {
  const { live, answer } = host();
  await show([person("u1", 1, [asks]), call("c1", 2, "t1", [quiet])], live);
  await see("u1", true);
  await answer(asks, true);
  await see("u1", false);
  expect(pill()?.textContent).toBe("1 waits for you");
  await show([call("c1", 2, "t1", [quiet])], live);
  expect(pill()?.textContent ?? "").not.toContain("wait");
});

test("the latest answer's items watch before they are ever on screen, so an answer arriving below raises the pill; an older answer's do not", async () => {
  const answered = [
    { kind: "reply", id: "r1", at: 1, turn: "t1", text: "Have a look.", agent: claude },
    call("c1", 2, "t1", [asks]),
    { kind: "turn", id: "t1", at: 3, outcome: "completed" },
  ] as AgentEntry[];
  const later = [
    person("u2", 4, []),
    { kind: "reply", id: "r2", at: 5, turn: "t4", text: "Done.", agent: claude },
    { kind: "turn", id: "t4", at: 6, outcome: "completed" },
  ] as AgentEntry[];
  for (const [entries, raised] of [
    [answered, true],
    [[...answered, ...later], false],
  ] as const) {
    const { live, answer, watched } = host();
    await show([...entries], live);
    await answer(asks, true);
    expect(watched(asks)).toBe(raised ? 1 : 0);
    expect(pill()?.textContent === "1 waits for you").toBe(raised);
    await act(async () => root.render(null));
  }
});
