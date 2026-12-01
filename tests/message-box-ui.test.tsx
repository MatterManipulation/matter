// @vitest-environment jsdom

import { act, type RefObject, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import type { SendKey } from "../src/sdk/chat.ts";
import type { ContextItem, Quote } from "../src/sdk/context-items.ts";
import { GLUON_LIMITS, type GluonRef } from "../src/sdk/gluons.ts";
import { ComputerAwayContext } from "../src/ui/conversation/away.ts";
import {
  type ComposerHandle,
  type ConversationAttachment,
  ConversationComposer,
} from "../src/ui/conversation/Composer.tsx";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import { GLUON_DRAG } from "../src/ui/gluons/dragging.ts";
import { type GluonHost, GluonHostContext } from "../src/ui/gluons/host.ts";
import { conversationHost, gluonHost } from "./bridge-fixture.ts";
import { boxText, drafted, messageBox, pasteInto, press, typeIn } from "./message-box-fixture.ts";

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

type Sent = { text: string; quoted: readonly ContextItem[]; gluons: readonly GluonRef[] };

/** A conversation's box as Matter's page draws it: the draft, files and
 * gluons kept while the box comes and goes, what went cleared once sent. */
function show(
  options: {
    sent?: string[];
    gluons?: GluonRef[];
    gluing?: GluonHost;
    send?: SendKey;
    /** Its computer is away (`ComputerAwayContext`). */
    away?: boolean;
  } = {},
) {
  const sent: Sent[] = [];
  const handle: RefObject<ComposerHandle | null> = { current: null };
  let held: readonly GluonRef[] = [];
  const host: {
    attach?: (name: string) => void;
    add?: (gluon: GluonRef) => void;
  } = {};
  const entries = (options.sent ?? []).map(
    (text, index): AgentEntry => ({
      kind: "message",
      id: `m${index}`,
      at: index,
      from: { kind: "person" },
      text,
      delivery: { state: "accepted", turn: `t${index}` },
    }),
  );
  function Host({ open = true }: { open?: boolean }) {
    const [draft, setDraft] = useState(drafted(""));
    const [gluons, setGluons] = useState<readonly GluonRef[]>(options.gluons ?? []);
    held = gluons;
    const [files, setFiles] = useState<ConversationAttachment[]>([]);
    // Kept at once, as Matter keeps a copy.
    host.attach = (name) =>
      setFiles((now) => [
        ...now,
        { key: `attachment-${now.length + 1}`, state: "ready", attachment: { id: name, name } },
      ]);
    host.add = (gluon) => setGluons((now) => [...now, gluon]);
    if (!open) return null;
    return (
      <ConversationHostContext.Provider
        value={conversationHost({
          send: { key: options.send ?? "enter", command: (event) => event.metaKey },
        })}
      >
        <GluonHostContext.Provider value={options.gluing ?? gluonHost()}>
          <ComputerAwayContext value={options.away === true}>
            <ConversationComposer
              ref={(made) => {
                handle.current = made;
              }}
              conversation="c"
              draft={draft}
              onDraftChange={setDraft}
              availability={{ kind: "ready" }}
              running={false}
              entries={entries}
              attachments={{
                items: files,
                addFiles: (added) => {
                  for (const file of added) host.attach?.(file.name);
                },
                remove: (key) => setFiles((now) => now.filter((file) => file.key !== key)),
              }}
              gluons={{ items: gluons, change: setGluons }}
              onSend={async (text, quoted, went) => {
                sent.push({ text, quoted, gluons: went });
                setDraft(drafted(""));
                setGluons((now) => now.filter((gluon) => !went.includes(gluon)));
              }}
              onStop={async () => {}}
            />
          </ComputerAwayContext>
        </GluonHostContext.Provider>
      </ConversationHostContext.Provider>
    );
  }
  return {
    sent,
    held: () => held,
    handle,
    host,
    render: async () => {
      await act(async () => root.render(<Host />));
      return messageBox(container, "Message");
    },
    close: () => act(async () => root.render(<Host open={false} />)),
  };
}

const quote = (text: string): Quote => ({
  kind: "text",
  title: `Claude: ${text}`,
  text,
  source: `r-${text}`,
});
const gluon = (id: string, title: string): GluonRef => ({
  quark: { id: "notes", installation: "inst-n", title: "Notes" },
  kind: "note",
  id,
  title,
});
const notes = gluon("n-1", "Notes");
/** The chips over the box, each as it reads. */
const chips = () =>
  [...container.querySelectorAll('[aria-label="Attached"] li')].map((chip) => chip.textContent);
const button = (name: string) => {
  const found = [...container.querySelectorAll("button")].find(
    (each) => each.getAttribute("aria-label") === name,
  );
  if (!found) throw new Error(`No ${name}`);
  return found;
};

test("Enter sends the words as typed, Markdown and all, and Shift+Enter starts a line", async () => {
  const box = show();
  const field = await box.render();
  await typeIn(field, "**Bold** and `code`");
  await press(field, "Enter", { shiftKey: true });
  await typeIn(field, "- a list");
  expect(box.sent).toEqual([]);
  await press(field, "Enter");
  expect(box.sent.map((each) => each.text)).toEqual(["**Bold** and `code`\n- a list"]);
  expect(boxText(field)).toBe("");
});

test("with ⌘ Enter chosen for several lines, Enter sends one line and starts the next once there are several", async () => {
  const box = show({ send: "mod-enter-multiline" });
  const field = await box.render();
  await typeIn(field, "One line");
  await press(field, "Enter", { shiftKey: true });
  await typeIn(field, "and another");
  // Several lines: Enter is the box's, as a new line.
  expect(await press(field, "Enter")).toBe(false);
  expect(box.sent).toEqual([]);
  await press(field, "Enter", { metaKey: true });
  expect(box.sent.map((each) => each.text)).toEqual(["One line\nand another"]);
  await typeIn(field, "Short");
  await press(field, "Enter");
  expect(box.sent.map((each) => each.text)).toEqual(["One line\nand another", "Short"]);
});

test("with ⌘ Enter chosen always, Enter never sends and ⌘ Enter does", async () => {
  const box = show({ send: "mod-enter" });
  const field = await box.render();
  await typeIn(field, "Short");
  expect(await press(field, "Enter")).toBe(false);
  expect(box.sent).toEqual([]);
  await press(field, "Enter", { metaKey: true });
  expect(box.sent.map((each) => each.text)).toEqual(["Short"]);
});

test("under a finger Return makes a line whatever Send with says, the keyboard says so, and the Send button sends", async () => {
  const finger = (query: string) =>
    ({
      matches: query === "(pointer: coarse)",
      addEventListener() {},
      removeEventListener() {},
    }) as unknown as MediaQueryList;
  const was = window.matchMedia;
  window.matchMedia = finger;
  try {
    const box = show({ send: "enter" });
    const field = await box.render();
    expect(field.getAttribute("enterkeyhint")).toBe("enter");
    await typeIn(field, "Half a thought");
    // Left to the field, which starts a line; nothing goes by the thumb, nor with ⌘.
    expect(await press(field, "Enter")).toBe(false);
    expect(await press(field, "Enter", { metaKey: true })).toBe(false);
    expect(box.sent).toEqual([]);
    await act(async () => button("Send").click());
    expect(box.sent.map((each) => each.text)).toEqual(["Half a thought"]);
  } finally {
    window.matchMedia = was;
  }
});

test("an input method's Enter picks its words and never sends", async () => {
  const box = show();
  const field = await box.render();
  await typeIn(field, "日本語");
  await press(field, "Enter", { isComposing: true });
  await press(field, "Enter", { keyCode: 229 });
  expect(box.sent).toEqual([]);
  await press(field, "Enter");
  expect(box.sent.map((each) => each.text)).toEqual(["日本語"]);
});

test("Up from an empty box or the first line brings back what was sent, and Down goes forward to what was typed", async () => {
  const box = show({ sent: ["deploy it", "check the logs"] });
  const field = await box.render();
  await press(field, "ArrowUp");
  expect(boxText(field)).toBe("check the logs");
  await press(field, "ArrowUp");
  expect(boxText(field)).toBe("deploy it");
  await press(field, "ArrowDown");
  await press(field, "ArrowDown");
  expect(boxText(field)).toBe("");
  // From the first line of what is typed, one press, its words kept to come back to.
  await typeIn(field, "half typed");
  await press(field, "ArrowUp");
  expect(boxText(field)).toBe("check the logs");
  await press(field, "ArrowDown");
  expect(boxText(field)).toBe("half typed");
  // Below the first line, Up is the caret's.
  await press(field, "Enter", { shiftKey: true });
  await press(field, "ArrowUp");
  expect(boxText(field)).toBe("half typed\n");
});

test("quotes, gluons and files sit over the box in the order added, and the message takes them in that order", async () => {
  const box = show();
  const field = await box.render();
  await act(async () => box.handle.current?.quote(quote("the first")));
  await act(async () => box.host.add?.(notes));
  await pasteInto(field, {}, [new File(["x"], "plan.pdf")]);
  await act(async () => box.handle.current?.quote(quote("the second")));
  expect(chips()).toEqual(["the first", "Notes", "plan.pdf", "the second"]);
  await typeIn(field, "compare these");
  await press(field, "Enter");
  // Each quote names the answer it came from.
  expect(box.sent).toEqual([
    { text: "compare these", quoted: [quote("the first"), quote("the second")], gluons: [notes] },
  ]);
});

test("each chip's × takes it out: a quote from the draft, a gluon and a file from their host", async () => {
  const box = show({ gluons: [notes] });
  const field = await box.render();
  await act(async () => box.handle.current?.quote(quote("a passage")));
  await pasteInto(field, {}, [new File(["x"], "plan.pdf")]);
  expect(chips()).toEqual(["Notes", "a passage", "plan.pdf"]);
  await act(async () => button("Remove quote").click());
  await act(async () => button("Remove Notes").click());
  await act(async () => button("Remove plan.pdf").click());
  expect(chips()).toEqual([]);
  expect(box.held()).toEqual([]);
  await typeIn(field, "just words");
  await press(field, "Enter");
  expect(box.sent).toEqual([{ text: "just words", quoted: [], gluons: [] }]);
});

test("closing the conversation keeps its words and chips, in their order, for when it opens again", async () => {
  const box = show();
  const field = await box.render();
  await typeIn(field, "compare");
  await act(async () => box.handle.current?.quote(quote("the first")));
  await act(async () => box.host.add?.(notes));
  await box.close();
  // Added while the box was closed: after what was there.
  await act(async () => box.host.attach?.("later.png"));
  const opened = await box.render();
  expect(boxText(opened)).toBe("compare");
  expect(chips()).toEqual(["the first", "Notes", "later.png"]);
  await act(async () => box.handle.current?.quote(quote("the second")));
  expect(chips()).toEqual(["the first", "Notes", "later.png", "the second"]);
});

const drop = (target: Element, dropped: GluonRef) =>
  act(async () => {
    const data = new Map([[GLUON_DRAG, JSON.stringify(dropped)]]);
    const transfer = { types: [...data.keys()], getData: (type: string) => data.get(type) ?? "" };
    for (const type of ["dragover", "drop"]) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: transfer });
      target.dispatchEvent(event);
    }
  });
const named = (name: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);

test("a gluon dropped on the box joins the message, once", async () => {
  const box = show();
  const field = await box.render();
  await drop(field, notes);
  await drop(field, notes);
  expect(box.held()).toEqual([notes]);
  await press(field, "Enter");
  expect(box.sent).toEqual([{ text: "", quoted: [], gluons: [notes] }]);
});

test("past the gluons one message carries, the box says so and sends nothing until some go", async () => {
  const many = Array.from({ length: GLUON_LIMITS.carried + 1 }, (_, at) =>
    gluon(`n-${at}`, `Note ${at}`),
  );
  const box = show({ gluons: many });
  const field = await box.render();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    `Only ${GLUON_LIMITS.carried} gluons`,
  );
  await press(field, "Enter");
  expect(box.sent).toEqual([]);
  await act(async () => named("Remove Note 0")?.click());
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await press(field, "Enter");
  expect(box.sent.map((each) => each.gluons.length)).toEqual([GLUON_LIMITS.carried]);
});

test("a gluon's chip peeks its owner's box, which Escape puts away", async () => {
  const box = show({ gluons: [notes] });
  await box.render();
  const chip = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Notes",
  );
  await act(async () => chip?.click());
  expect(container.querySelector('[role="dialog"][aria-label="Notes"]')?.textContent).toContain(
    "The box of Notes",
  );
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(container.querySelector('[role="dialog"]')).toBeNull();
});

test("a chip's peek stays inside its window: as tall as the room allows, under its chip where there is more room there, moved in from the edge", async () => {
  const size = { innerWidth: window.innerWidth, innerHeight: window.innerHeight };
  const resize = (to: typeof size) => {
    for (const [name, value] of Object.entries(to))
      Object.defineProperty(window, name, { configurable: true, value });
  };
  const laid = HTMLElement.prototype.getBoundingClientRect;
  // A 360 by 640 window; the chip near its middle, at 200 from its left.
  resize({ innerWidth: 360, innerHeight: 640 });
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    // The peek as its CSS lays it out: over its chip, 360 wide, a held box tall.
    if (this.getAttribute("role") === "dialog") return new DOMRect(200, -206, 360, 500);
    if (this.dataset.kind === "gluon") return new DOMRect(200, 300, 100, 26);
    return new DOMRect(0, 0, 0, 0);
  };
  try {
    const box = show({ gluons: [notes] });
    await box.render();
    const chip = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Notes",
    );
    await act(async () => chip?.click());
    const peek = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Notes"]');
    // 286 above it, 300 under it: under it, as tall as that room.
    expect(peek?.dataset.side).toBe("below");
    expect(peek?.style.maxHeight).toBe("300px");
    // Its right edge was 200 past the window's: in, 8 from its edges.
    expect(peek?.style.maxWidth).toBe("344px");
    expect(peek?.style.translate).toBe("-192px");
  } finally {
    HTMLElement.prototype.getBoundingClientRect = laid;
    resize(size);
  }
});

test("a button in a peeked box acts in its owner's box, never sending the message", async () => {
  const host = {
    ...gluonHost(),
    // As a quark's own button, which submits unless told otherwise.
    Box: () => <button type="submit">Mark done</button>,
  };
  const box = show({ gluons: [notes], gluing: host });
  await box.render();
  const chip = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Notes",
  );
  await act(async () => chip?.click());
  const inBox = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Mark done",
  );
  await act(async () => inBox?.click());
  expect(box.sent).toEqual([]);
});

test("a form in a peeked box submits in its owner's box, never sending the message", async () => {
  const asked: string[] = [];
  const host = {
    ...gluonHost(),
    Box: () => (
      <form
        aria-label="Rename"
        onSubmit={(event) => {
          event.preventDefault();
          asked.push("rename");
        }}
      >
        <input aria-label="New name" />
      </form>
    ),
  };
  const box = show({ gluons: [notes], gluing: host });
  await box.render();
  const chip = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Notes",
  );
  await act(async () => chip?.click());
  // As Enter in its field submits it: with no button that sent it.
  await act(async () =>
    document.querySelector<HTMLFormElement>('form[aria-label="Rename"]')?.requestSubmit(),
  );
  expect(asked).toEqual(["rename"]);
  expect(box.sent).toEqual([]);
  // Pressing in the peek keeps it open: only a press away puts it away.
  await act(async () => {
    document
      .querySelector('input[aria-label="New name"]')
      ?.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  });
  expect(document.querySelector('[role="dialog"][aria-label="Notes"]')).not.toBeNull();
  await act(async () => {
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  });
  expect(document.querySelector('[role="dialog"][aria-label="Notes"]')).toBeNull();
});

test("with its computer away, every box keeps what is typed and sends nothing silently, by Enter or by Send, without repeating why", async () => {
  const box = show({ away: true });
  const field = await box.render();
  await typeIn(field, "Half a thought");
  expect(await press(field, "Enter")).toBe(true);
  const send = container.querySelector<HTMLButtonElement>("button.conversation-send");
  expect(send?.disabled).toBe(true);
  expect(send?.getAttribute("aria-label")).toBe("Send");
  await act(async () => send?.click());
  expect(box.sent).toEqual([]);
  expect(field.value).toBe("Half a thought");
});
