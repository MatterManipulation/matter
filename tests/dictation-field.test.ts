// @vitest-environment jsdom

import { afterEach, expect, test } from "vitest";
import { inFrame, markField, writeField } from "../src/shell/dictation-field.ts";

/** Runs the source a frame would get, as the frame runs it: the function's
 * own text, which can't reach anything of this module. */
const run = (source: string) => new Function(`return ${source}`)() as unknown;

/** Every text `execCommand("insertText")` was asked to write, which jsdom
 * doesn't do itself. */
function writes(accept = true) {
  const written: string[] = [];
  document.execCommand = (command: string, _ui?: boolean, value?: string) => {
    if (command === "insertText" && value !== undefined) written.push(value);
    return accept;
  };
  return written;
}

function field(html: string) {
  document.body.innerHTML = html;
  const element = document.body.firstElementChild as HTMLElement;
  element.focus();
  return element;
}

afterEach(() => {
  document.body.innerHTML = "";
});

test("only a field that takes text is one, and a password field is a secret", () => {
  const kind = (html: string) => {
    field(html);
    return run(inFrame(markField, "take"));
  };
  expect(kind("<input>")).toBe("text");
  expect(kind('<input type="search">')).toBe("text");
  expect(kind("<textarea></textarea>")).toBe("text");
  expect(kind('<input type="password">')).toBe("secret");
  expect(kind("<input readonly>")).toBe("none");
  expect(kind("<textarea disabled></textarea>")).toBe("none");
  expect(kind('<input type="checkbox">')).toBe("none");
  expect(kind('<button type="button">Send</button>')).toBe("none");
  document.body.innerHTML = "";
  expect(run(inFrame(markField, "take"))).toBe("none");
});

test("the take's field gets the text, after a space when the caret follows a word", () => {
  const written = writes();
  const input = field('<input value="hello">') as HTMLInputElement;
  input.setSelectionRange(5, 5);
  run(inFrame(markField, "a"));
  expect(run(inFrame(writeField, "a", "fix the test."))).toBe("written");
  expect(written).toEqual([" fix the test."]);

  // At the start of a field, or after a space, none is added.
  input.value = "";
  run(inFrame(markField, "b"));
  run(inFrame(writeField, "b", "Hello."));
  input.value = "hello ";
  input.setSelectionRange(6, 6);
  run(inFrame(markField, "c"));
  run(inFrame(writeField, "c", "world"));
  expect(written.slice(1)).toEqual(["Hello.", "world"]);
});

test("nothing is written once focus leaves the take's field, or for another take", () => {
  const written = writes();
  document.body.innerHTML = "<input id=a><input id=b>";
  const [a, b] = [...document.querySelectorAll("input")];
  a?.focus();
  run(inFrame(markField, "take"));
  b?.focus();
  expect(run(inFrame(writeField, "take", "lost"))).toBe("moved");
  a?.focus();
  run(inFrame(markField, "first"));
  expect(run(inFrame(writeField, "second", "late"))).toBe("moved");
  // A field is written once: the take's mark goes with the write.
  run(inFrame(markField, "once"));
  run(inFrame(writeField, "once", "one"));
  expect(run(inFrame(writeField, "once", "two"))).toBe("moved");
  expect(written).toEqual(["one"]);
});

test("a field that takes no text says so", () => {
  writes(false);
  field("<textarea></textarea>");
  run(inFrame(markField, "take"));
  expect(run(inFrame(writeField, "take", "words"))).toBe("refused");
});
