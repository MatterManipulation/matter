// What dictation runs in the focused frame, Matter's page or a frame in it,
// as a function's own source: each must use nothing outside itself.
import type { FieldKind, WriteResult } from "../contract/desk-dictation.ts";

/** Whether the focused element takes text, keeping it as `take`'s field when it does. */
export function markField(take: string): FieldKind {
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  const store = globalThis as unknown as Record<symbol, unknown>;
  delete store[Symbol.for("matter.dictation")];
  if (!(element instanceof HTMLElement)) return "none";
  const typed = ["text", "search", "email", "url", "tel"];
  let kind: FieldKind = "none";
  if (element instanceof HTMLInputElement) {
    if (element.type === "password") kind = "secret";
    else if (typed.includes(element.type) && !element.readOnly && !element.disabled) kind = "text";
  } else if (element instanceof HTMLTextAreaElement) {
    if (!element.readOnly && !element.disabled) kind = "text";
  } else if (element.isContentEditable) kind = "text";
  if (kind === "text")
    store[Symbol.for("matter.dictation")] = { take, field: new WeakRef(element) };
  return kind;
}

/** Writes `text` at the caret of `take`'s field, as typing would, after a
 * space when the character before the caret isn't one. */
export function writeField(take: string, text: string): WriteResult {
  const store = globalThis as unknown as Record<symbol, unknown>;
  const kept = store[Symbol.for("matter.dictation")] as
    | { take: string; field: WeakRef<HTMLElement> }
    | undefined;
  delete store[Symbol.for("matter.dictation")];
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  // A frame left for another keeps its active element: only a focused document counts.
  if (!kept || kept.take !== take || !element || element !== kept.field.deref()) return "moved";
  if (!document.hasFocus()) return "moved";
  let before = "";
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)
    before = element.value.slice(0, element.selectionStart ?? 0).slice(-1);
  else {
    const selection = element.ownerDocument.getSelection();
    if (selection && selection.rangeCount > 0) {
      const range = selection.getRangeAt(0).cloneRange();
      range.collapse(true);
      range.setStart(element, 0);
      before = range.toString().slice(-1);
    }
  }
  const spaced = before !== "" && !/\s/.test(before) ? ` ${text}` : text;
  return document.execCommand("insertText", false, spaced) ? "written" : "refused";
}

/** `fn` called with `args`, as source a frame runs. */
export function inFrame<Args extends unknown[]>(fn: (...args: Args) => unknown, ...args: Args) {
  return `(${fn.toString()})(${args.map((arg) => JSON.stringify(arg)).join(", ")})`;
}
