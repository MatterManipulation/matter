// @vitest-environment jsdom

import { act, type RefObject, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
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
    gluons?: GluonRef[];
    gluing?: GluonHost;
    send?: SendKey;
    /** Its computer is away (`ComputerAwayContext`). */
    away?: boolean;
    /** What the box holds as it is first drawn. */
    draft?: string;
  } = {},
) {
  const sent: Sent[] = [];
  const handle: RefObject<ComposerHandle | null> = { current: null };
  let held: readonly GluonRef[] = [];
  const host: {
    attach?: (name: string) => void;
    /** Opens the box again, as its conversation is opened: words go in first. */
    open?: (words?: string) => void;
  } = {};
  function Host() {
    const [draft, setDraft] = useState(drafted(options.draft ?? ""));
    const [focus, setFocus] = useState(0);
    host.open = (words) => {
      if (words !== undefined) setDraft((now) => drafted(now.text + words));
      setFocus((now) => now + 1);
    };
    const [gluons, setGluons] = useState<readonly GluonRef[]>(options.gluons ?? []);
    held = gluons;
    const [files, setFiles] = useState<ConversationAttachment[]>([]);
    // Kept at once, as Matter keeps a copy.
    host.attach = (name) =>
      setFiles((now) => [
        ...now,
        { key: `attachment-${now.length + 1}`, state: "ready", attachment: { id: name, name } },
      ]);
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
              focus={focus}
              onDraftChange={setDraft}
              availability={{ kind: "ready" }}
              running={false}
              entries={[]}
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
    /** Opens the box, `words` after what it holds. */
    open: (words?: string) => act(async () => host.open?.(words)),
    render: async () => {
      await act(async () => root.render(<Host />));
      return messageBox(container, "Message");
    },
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

test("a gluon's chip over the box drags as the gluon", async () => {
  const box = show({ gluons: [notes] });
  await box.render();
  const chip = [...container.querySelectorAll("button")]
    .find((each) => each.textContent === "Notes")
    ?.closest('[draggable="true"]');
  if (!chip) throw new Error("No draggable chip");
  const carried = new Map<string, string>();
  await act(async () => {
    const event = new Event("dragstart", { bubbles: true });
    Object.defineProperty(event, "dataTransfer", {
      value: { setData: (type: string, data: string) => carried.set(type, data) },
    });
    chip.dispatchEvent(event);
  });
  expect(JSON.parse(carried.get(GLUON_DRAG) ?? "null")).toEqual(notes);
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

test("opened with a draft, the box takes the keys with the caret after the draft's last word", async () => {
  // As Settings → Skills' Teach a skill opens it: drawn with the draft.
  const first = show({ draft: "Teach a skill: " });
  const box = await first.render();
  await first.open();
  expect(document.activeElement).toBe(box);
  expect([box.selectionStart, box.selectionEnd]).toEqual([15, 15]);

  // Opened again with more after what the person had typed, their caret elsewhere.
  box.setSelectionRange(0, 0);
  box.blur();
  await first.open("Change my skill “Notes”: ");
  expect(document.activeElement).toBe(box);
  expect(box.selectionStart).toBe(boxText(box).length);
});
