// @vitest-environment jsdom
import { expect, test } from "vitest";
import { windowOutline } from "../src/sdk/window-outline.ts";

const drawn = (html: string) => {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.replaceChildren(root);
  return root;
};

test("an outline lists a window's parts in order, by role and name, with what they hold", () => {
  const root = drawn(`
    <h2>Today</h2>
    <label for="title">Title</label><input id="title" value="Milk">
    <button>Add</button>
    <button aria-label="Close" disabled><svg></svg></button>
    <input type="checkbox" aria-label="Done" checked>
    <a href="https://example.com">Source</a>
    <p>Words that aren't a part</p>`);
  expect(windowOutline(root).split("\n")).toEqual([
    'heading "Today"',
    'textbox "Title" value "Milk"',
    'button "Add"',
    'button "Close" disabled',
    'checkbox "Done" checked',
    'link "Source"',
  ]);
});

test("a password's value never shows, and what's hidden isn't listed", () => {
  const root = drawn(`
    <input type="password" aria-label="Key" value="secret">
    <div hidden><button>Gone</button></div>
    <div aria-hidden="true"><button>Decoration</button></div>
    <input type="hidden" value="internal">`);
  expect(windowOutline(root)).toBe('textbox "Key"');
});

test("a long window is cut, saying how much is left out", () => {
  const root = drawn("<button>x</button>".repeat(5_000));
  const lines = windowOutline(root).split("\n");
  expect(lines.length).toBeLessThan(5_000);
  expect(lines.at(-1)).toMatch(/^\(\d+ more left out\)$/);
});

test("what an element owns, drawn elsewhere in the document, is listed after its own children, unless its owner is out of sight", () => {
  // As a web page's place owns the page, which Matter draws outside every window.
  const root = drawn(`
    <div id="window">
      <button>Back</button>
      <div aria-owns="page"><button>Reload</button></div>
      <button>After</button>
      <div hidden aria-owns="resting"></div>
    </div>
    <div id="page"><button>Find</button></div>
    <div id="resting"><button>A hidden place's</button></div>`);
  expect(windowOutline(root.querySelector("#window") as Element).split("\n")).toEqual([
    'button "Back"',
    'button "Reload"',
    'button "Find"',
    'button "After"',
  ]);
});

test("an element an owner names twice over, or two owners name, is listed once", () => {
  const own = drawn(`<div aria-owns="b b"><button id="b">Inside</button></div>`);
  expect(windowOutline(own)).toBe('button "Inside"');
  const shared = drawn(`
    <div aria-owns="page"></div>
    <div aria-owns="page"></div>
    <section id="page"><button>Reload</button></section>`);
  expect(windowOutline(shared).split("\n")).toEqual(['button "Reload"']);
});
