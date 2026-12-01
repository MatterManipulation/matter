// The message box in a test DOM, typed into as a browser does: jsdom edits
// nothing and moves no caret on a key, so these do what the browser would
// where the box leaves a key to it.
import { act } from "react";
import type { MessageDraft } from "../src/ui/conversation/message-draft.ts";

/** A test DOM lays nothing out: a selection's box is somewhere. */
export function layoutStubs() {
  Range.prototype.getBoundingClientRect = () => new DOMRect(10, 10, 40, 12);
}

/** The message box named `label`, or the only one. */
export async function messageBox(scope: ParentNode, label?: string): Promise<HTMLTextAreaElement> {
  const found = scope.querySelector<HTMLTextAreaElement>(
    `textarea${label ? `[aria-label="${label}"]` : ""}`,
  );
  if (!found) throw new Error(`No message box${label ? ` named ${label}` : ""}`);
  return found;
}

export const boxText = (box: HTMLTextAreaElement) => box.value;

/** The box's text set as the browser sets it on input, the caret at `caret`. */
function set(box: HTMLTextAreaElement, text: string, caret = text.length) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(box, text);
  box.setSelectionRange(caret, caret);
  box.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Words typed where the caret is. */
export async function typeIn(box: HTMLTextAreaElement, text: string) {
  await act(async () => {
    const { selectionStart: start, selectionEnd: end, value } = box;
    set(box, value.slice(0, start) + text + value.slice(end), start + text.length);
  });
}

/** The box's text replaced by `text`, the caret after it. */
export async function writeIn(box: HTMLTextAreaElement, text: string) {
  await act(async () => set(box, text));
}

/** A key pressed in the box, and what the browser does with one the box
 * leaves to it: Shift+Enter starts a line, and Up on the first line or Down
 * on the last takes the caret to the start or end of the text. Whether the
 * box took the key. */
export async function press(box: HTMLTextAreaElement, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  await act(async () => {
    box.dispatchEvent(event);
    const { selectionStart: start, value } = box;
    if (!event.defaultPrevented && !init.isComposing) {
      if (key === "Enter" && init.shiftKey)
        set(box, `${value.slice(0, start)}\n${value.slice(start)}`, start + 1);
      if (key === "ArrowUp" && !value.slice(0, start).includes("\n")) box.setSelectionRange(0, 0);
      if (key === "ArrowDown" && !value.slice(start).includes("\n"))
        box.setSelectionRange(value.length, value.length);
    }
    box.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, ...init }));
  });
  return event.defaultPrevented;
}

/** The caret put at `offset` in the box's text, as a click there puts it. */
export async function caretAt(box: HTMLTextAreaElement, offset: number) {
  await act(async () => {
    box.focus();
    box.setSelectionRange(offset, offset);
    document.dispatchEvent(new Event("selectionchange"));
  });
}

/** What a paste delivers: text by type, and files. */
export async function pasteInto(
  box: HTMLTextAreaElement,
  data: Record<string, string>,
  files: File[] = [],
) {
  const event = Object.assign(new Event("paste", { bubbles: true, cancelable: true }), {
    clipboardData: {
      files,
      types: [...Object.keys(data), ...(files.length ? ["Files"] : [])],
      getData: (type: string) => data[type] ?? "",
    },
  });
  await act(async () => box.dispatchEvent(event));
  return event.defaultPrevented;
}

/** A draft of words alone, as an owner holds one. */
export const drafted = (text: string): MessageDraft => ({ text, chips: [] });
