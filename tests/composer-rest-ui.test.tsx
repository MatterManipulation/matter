// @vitest-environment jsdom
// On a compact page a conversation's message box rests as one line: what
// opens it, what closes it, and what it keeps meanwhile.
import { dismissTop, type WindowFrame, WindowFrameContext } from "@matter/ui/host";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AgentConversationView } from "../src/ui/conversation/AgentConversationView.tsx";
import type { ConversationComposerProps } from "../src/ui/conversation/Composer.tsx";
import { ConversationComposer } from "../src/ui/conversation/Composer.tsx";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import type { ConversationRequest } from "../src/ui/conversation/types.ts";
import { conversationHost } from "./bridge-fixture.ts";
import {
  boxText,
  drafted,
  layoutStubs,
  messageBox,
  press as pressKey,
  writeIn,
} from "./message-box-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  layoutStubs();
  pointer(true);
  page(360, 780);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Whether the pointer is a finger, as the page reads it. */
function pointer(coarse: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: coarse && query === "(pointer: coarse)",
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}
function page(width: number, height: number) {
  vi.stubGlobal("innerWidth", width);
  vi.stubGlobal("innerHeight", height);
}
/** The page resized, as the keyboard coming up or going resizes it. */
const resize = (width: number, height: number) =>
  act(async () => {
    page(width, height);
    window.dispatchEvent(new Event("resize"));
  });

const frameOf = (compact: boolean): WindowFrame => ({
  active: true,
  inSight: true,
  compact,
  sidebar: { collapsed: false, width: 180, resize: () => {}, present: () => () => {} },
  endPanel: { collapsed: true, width: 200, resize: () => {}, present: () => () => {} },
  command: () => () => {},
  showActions: () => () => {},
  showAsk: () => () => {},
  dialogs: null,
});

type Shown = Partial<ConversationComposerProps> & {
  compact?: boolean;
  requests?: readonly ConversationRequest[];
  text?: string;
};
const sent: string[] = [];
let stops = 0;
beforeEach(() => {
  sent.length = 0;
  stops = 0;
});

function View({ compact = true, requests = [], text = "", ...props }: Shown) {
  const [draft, setDraft] = useState(drafted(text));
  return (
    <WindowFrameContext.Provider value={frameOf(compact)}>
      <ConversationHostContext.Provider value={conversationHost({})}>
        <section aria-label="Window">
          <AgentConversationView
            label="Conversation"
            allowedActions={false}
            transcript={{
              entries: [
                {
                  kind: "reply",
                  id: "r1",
                  at: 1,
                  turn: "t1",
                  agent: { id: "a", name: "Agent" },
                  text: "An answer",
                },
              ],
              requests,
              name: "Agent",
              onOpenLink() {},
              onOpenAttachment() {},
            }}
            composer={{
              conversation: "c",
              draft,
              onDraftChange: setDraft,
              availability: { kind: "ready" },
              running: false,
              attachments: { items: [], addFiles() {}, remove() {} },
              onSend: async (words) => {
                sent.push(words);
                setDraft(drafted(""));
              },
              onStop: async () => {
                stops += 1;
              },
              bar: { start: <button type="button">Agent and model</button> },
              ...props,
            }}
          />
        </section>
      </ConversationHostContext.Provider>
    </WindowFrameContext.Provider>
  );
}
const draw = (props: Shown = {}) => act(async () => root.render(<View {...props} />));
const box = () => messageBox(container, "Message");
const resting = () => container.querySelector(".conversation-composer")?.hasAttribute("data-rest");
const windowOf = () => container.querySelector('[aria-label="Window"]');
const named = (name: string) => {
  const found = [...container.querySelectorAll<HTMLElement>("button, [role=menuitem]")].find(
    (each) => each.getAttribute("aria-label") === name || each.textContent === name,
  );
  if (!found) throw new Error(`No ${name}`);
  return found;
};
/** A press as a browser makes it: the pointer, the focus a button takes, the click. */
const press = (target: HTMLElement) =>
  act(async () => {
    target.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    if (target instanceof HTMLButtonElement) target.focus();
    target.click();
  });
const touchLine = async () => {
  const input = await box();
  await act(async () => {
    input.focus();
    input.click();
  });
  return input;
};
const back = async () => {
  let met: string | undefined;
  await act(async () => {
    met = dismissTop(windowOf());
  });
  return met;
};

test("compact, the box rests; a page with room, and a conversation not started yet, keep it whole", async () => {
  await draw();
  expect(resting()).toBe(true);
  await draw({ compact: false });
  expect(resting()).toBe(false);
  await act(async () =>
    root.render(
      <WindowFrameContext.Provider value={frameOf(true)}>
        <ConversationComposer
          conversation="new"
          draft={drafted("")}
          onDraftChange={() => {}}
          availability={{ kind: "ready" }}
          onSend={async () => {}}
        />
      </WindowFrameContext.Provider>,
    ),
  );
  expect(resting()).toBe(false);
});

test("a touch on the line opens it, and Back closes it once, the draft kept and the keyboard let go", async () => {
  await draw();
  const input = await touchLine();
  expect(resting()).toBe(false);
  await writeIn(input, "Start wave 2");
  expect(await back()).toBe("closed");
  expect(resting()).toBe(true);
  expect(boxText(await box())).toBe("Start wave 2");
  expect(document.activeElement).not.toBe(input);
  expect(await back()).toBe("none");
  // The same words again as it is touched again.
  await touchLine();
  expect(resting()).toBe(false);
  expect(boxText(await box())).toBe("Start wave 2");
});

test("another window's Back, or home's, leaves an open box as it is", async () => {
  await draw();
  await touchLine();
  expect(dismissTop(document.createElement("div"))).toBe("none");
  expect(dismissTop(null)).toBe("none");
  expect(resting()).toBe(false);
});

test("a tap on the transcript closes it; a press on what floats over the box doesn't", async () => {
  await draw({ requests: [approval] });
  await touchLine();
  const card = container.querySelector<HTMLElement>('[aria-label="Waiting for your answer"]');
  if (!card) throw new Error("No card");
  await act(async () => card.click());
  expect(resting()).toBe(false);
  await act(async () =>
    container.querySelector<HTMLElement>('[role="log"][aria-label="Conversation"]')?.click(),
  );
  expect(resting()).toBe(true);
});

test("the keyboard dismissed closes it, its focus kept or not; a page turned on its side doesn't", async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  await draw();
  await touchLine();
  await resize(360, 460);
  expect(resting()).toBe(false);
  // Turned on its side, keyboard up: taller or shorter, that is no keyboard going.
  await resize(780, 180);
  await resize(360, 460);
  expect(resting()).toBe(false);
  vi.advanceTimersByTime(5000);
  await resize(360, 780);
  expect(resting()).toBe(true);
  // The keyboard gone with the focus let go, as an iPhone's Done does.
  const input = await touchLine();
  await resize(360, 460);
  await act(async () => input.blur());
  expect(resting()).toBe(false);
  await resize(360, 780);
  expect(resting()).toBe(true);
});

test("a menu of the box in use keeps it open as the keyboard goes; Back then closes the menu, then the box", async () => {
  await draw();
  await touchLine();
  await resize(360, 460);
  await press(named("Add to the message"));
  await resize(360, 780);
  expect(resting()).toBe(false);
  expect(container.querySelector('[role="menu"]')).not.toBeNull();
  expect(await back()).toBe("closed");
  expect(container.querySelector('[role="menu"]')).toBeNull();
  expect(resting()).toBe(false);
  // The page growing a little later, as a browser's bar folds, closes nothing more.
  await resize(360, 800);
  expect(resting()).toBe(false);
  expect(await back()).toBe("closed");
  expect(resting()).toBe(true);
});

test("a page turned in steps, its keyboard put away as it turns, keeps the box open; dismissed later, it closes", async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  await draw();
  await touchLine();
  await resize(360, 460);
  // Wide first, under the keyboard it had; the keyboard goes a moment later.
  await resize(726, 180);
  vi.advanceTimersByTime(400);
  await resize(726, 336);
  expect(resting()).toBe(false);
  // Upright again, the screen turned before the page has its width.
  vi.advanceTimersByTime(5000);
  await resize(726, 180);
  vi.stubGlobal("screen", { width: 1, height: 2 });
  await resize(726, 336);
  expect(resting()).toBe(false);
  await resize(360, 700);
  expect(resting()).toBe(false);
  // The keyboard up there, and put away.
  vi.advanceTimersByTime(5000);
  await resize(360, 460);
  await resize(360, 700);
  expect(resting()).toBe(true);
});

const suggested = () => container.querySelector('[role="listbox"]') !== null;
const COMMANDS = { commands: [{ name: "compact" }] };
const FILES = {
  find: async () => ({
    ok: true as const,
    root: "/work",
    separator: "/" as const,
    entries: [{ path: "found.ts", folder: false }],
  }),
};

test.each([
  ["commands", "/co", COMMANDS],
  ["files", "@fo", FILES],
] as const)(
  "Back puts the suggested %s away before the box, and they stay away until the person types on",
  async (_, words, offers) => {
    await draw(offers);
    await writeIn(await touchLine(), words);
    expect(suggested()).toBe(true);
    expect(await back()).toBe("closed");
    expect(suggested()).toBe(false);
    expect(resting()).toBe(false);
    expect(await back()).toBe("closed");
    expect(resting()).toBe(true);
    const input = await touchLine();
    expect(suggested()).toBe(false);
    await writeIn(input, `${words}u`);
    expect(suggested()).toBe(words === "@fo");
    // The same words again, typed anew, are theirs to complete again.
    await writeIn(input, words);
    expect(suggested()).toBe(true);
  },
);

test("suggestions open again with the box are still over it for Back", async () => {
  await draw(COMMANDS);
  // Words put in the box at rest, as a handoff puts them.
  await writeIn(await box(), "/co");
  await touchLine();
  expect(suggested()).toBe(true);
  expect(await back()).toBe("closed");
  expect(suggested()).toBe(false);
  expect(resting()).toBe(false);
});

test("on a page with room too, Back and Escape put the suggestions away, and the box stays", async () => {
  await draw({ ...COMMANDS, compact: false });
  const input = await touchLine();
  await writeIn(input, "/co");
  expect(await back()).toBe("closed");
  expect(suggested()).toBe(false);
  expect(await back()).toBe("none");
  await writeIn(input, "/com");
  expect(suggested()).toBe(true);
  expect(await pressKey(input, "Escape")).toBe(true);
  expect(suggested()).toBe(false);
  expect(document.activeElement).toBe(input);
});

test("at rest the field says nothing of suggestions that aren't drawn", async () => {
  await draw(COMMANDS);
  // Words put in the box at rest, as a handoff puts them.
  await writeIn(await box(), "/co");
  expect(suggested()).toBe(false);
  const input = await box();
  expect(input.getAttribute("aria-expanded")).toBe("false");
  expect(input.hasAttribute("aria-controls")).toBe(false);
  expect(input.hasAttribute("aria-activedescendant")).toBe(false);
  await touchLine();
  expect(input.getAttribute("aria-expanded")).toBe("true");
  const list = input.getAttribute("aria-controls");
  expect(container.querySelector('[role="listbox"]')?.id).toBe(list);
});

test("a window made taller with a mouse is no keyboard: the box stays open", async () => {
  pointer(false);
  await draw();
  await touchLine();
  await resize(360, 460);
  await resize(360, 780);
  expect(resting()).toBe(false);
});

test("Send from the line sends the draft and opens nothing; Stop is one press", async () => {
  await draw({ text: "Yes, start" });
  await press(named("Send"));
  expect(sent).toEqual(["Yes, start"]);
  expect(resting()).toBe(true);
  await draw({ running: true });
  await press(named("Stop"));
  expect(stops).toBe(1);
  expect(resting()).toBe(true);
});

test("Send that takes Stop's place in the line waits a moment, so a tap meant to stop sends no draft", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await draw({ text: "Yes, start" });
  // A line no turn ended in sends at once; a turn gone in a blink counts too.
  expect((named("Send") as HTMLButtonElement).disabled).toBe(false);
  for (const ran of [5000, 50]) {
    await draw({ running: true });
    await act(async () => {
      vi.advanceTimersByTime(ran);
    });
    await press(named("Stop"));
    await draw({ running: false });
    await press(named("Send"));
    expect(sent).toEqual([]);
    expect(resting()).toBe(true);
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
  }
  await press(named("Send"));
  expect(sent).toEqual(["Yes, start"]);
});

test("an open box's Send, which Stop stands beside, waits for nothing as a turn ends", async () => {
  await draw({ text: "Yes, start", running: true });
  await touchLine();
  await draw({ running: false });
  await press(named("Send"));
  expect(sent).toEqual(["Yes, start"]);
});

test("an attachment shows at rest as it does open, and taking it out there opens nothing", async () => {
  const removed: string[] = [];
  await draw({
    attachments: {
      items: [{ key: "a1", state: "ready", attachment: { id: "a1", name: "plan.pdf" } }],
      addFiles() {},
      remove: (key) => removed.push(key),
    },
  });
  expect(container.querySelector('[aria-label="Attached"]')?.textContent).toContain("plan.pdf");
  await press(named("Remove plan.pdf"));
  expect(removed).toEqual(["a1"]);
  expect(resting()).toBe(true);
});

test("opening a conversation puts no finger's keyboard up: it rests; with a mouse the box takes the keys", async () => {
  await draw({ focus: 1 });
  expect(resting()).toBe(true);
  expect(document.activeElement).not.toBe(await box());
  pointer(false);
  await act(async () => root.unmount());
  root = createRoot(container);
  await draw({ focus: 1 });
  expect(resting()).toBe(false);
  expect(document.activeElement).toBe(await box());
});

test("a box that takes no words opens at a touch too, for what is in it", async () => {
  await draw({ availability: { kind: "blocked", placeholder: "Choose its permissions below" } });
  expect(resting()).toBe(true);
  expect((await box()).placeholder).toBe("Choose its permissions below");
  await act(async () => container.querySelector<HTMLElement>(".conversation-composer")?.click());
  expect(resting()).toBe(false);
  expect(await back()).toBe("closed");
  expect(resting()).toBe(true);
});

test("another conversation shown rests, whatever the one before it did", async () => {
  await draw();
  await touchLine();
  await draw({ conversation: "other" });
  expect(resting()).toBe(true);
});

test("a box in use as the page becomes compact stays open", async () => {
  await draw({ compact: false });
  await touchLine();
  await draw();
  expect(resting()).toBe(false);
});

const approval: ConversationRequest = {
  owner: { kind: "matter" },
  kind: "approval",
  approval: {
    id: "a",
    askedAt: 1,
    title: "git push",
    toolKind: "execute",
    input: "git push",
    options: [
      { id: "once", name: "Allow once", kind: "allow_once" },
      { id: "no", name: "Decline", kind: "reject_once" },
    ],
  },
};

test("a card that waits stays ready to answer as the box opens and closes", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await draw({ requests: [approval] });
  const ready = () => !(named("Decline") as HTMLButtonElement).disabled;
  expect(ready()).toBe(false);
  await act(async () => {
    vi.advanceTimersByTime(2000);
  });
  expect(ready()).toBe(true);
  await touchLine();
  expect(ready()).toBe(true);
  await back();
  expect(ready()).toBe(true);
});
