// @vitest-environment jsdom
import { SearchField, useEscapeToClose } from "@matter/ui";
import { act, createRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let closed = 0;
beforeEach(() => {
  closed = 0;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** A search field in a layer that Escape closes, as a popover is. */
function InLayer({ variant }: { variant?: "quiet" }) {
  const [query, setQuery] = useState("");
  useEscapeToClose(() => {
    closed += 1;
  });
  return (
    <SearchField
      label="Search notes"
      value={query}
      onValue={setQuery}
      {...(variant ? { variant } : {})}
    />
  );
}

const field = () => container.querySelector<HTMLInputElement>('input[aria-label="Search notes"]');
const clear = () =>
  container.querySelector<HTMLButtonElement>('button[aria-label="Clear Search notes"]');
const type = (value: string) =>
  act(() => {
    const input = field() as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const pressEscape = () =>
  act(() => {
    field()?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });

test("its ref reaches the input and can focus it", () => {
  const ref = createRef<HTMLInputElement>();
  act(() =>
    root.render(<SearchField ref={ref} label="Search notes" value="" onValue={() => {}} />),
  );
  expect(ref.current).toBe(field());
  act(() => ref.current?.focus());
  expect(document.activeElement).toBe(field());
  act(() => root.render(null));
  expect(ref.current).toBeNull();
});

test("the field is named by its label, which it shows until something is typed", () => {
  act(() => root.render(<InLayer />));
  expect(field()?.placeholder).toBe("Search notes");
  expect(clear()).toBeNull();
  type("draft");
  expect(field()?.value).toBe("draft");
});

test("its clear button shows once something is typed, empties it and leaves the focus in it", () => {
  act(() => root.render(<InLayer />));
  type("draft");
  act(() => clear()?.click());
  expect(field()?.value).toBe("");
  expect(document.activeElement).toBe(field());
  expect(clear()).toBeNull();
});

test("Escape that ends an input method's composition leaves what was typed", () => {
  act(() => root.render(<InLayer />));
  type("draft");
  act(() => {
    field()?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(field()?.value).toBe("draft");
});

test("Escape empties the field before anything else hears it, then goes on", () => {
  act(() => root.render(<InLayer />));
  type("draft");
  pressEscape();
  expect(field()?.value).toBe("");
  expect(closed).toBe(0);
  pressEscape();
  expect(closed).toBe(1);
});

test("a field that can't be changed offers no Clear, and its Escape goes on with its text kept", () => {
  const changed: string[] = [];
  const render = (how: { disabled?: boolean; readOnly?: boolean }) =>
    act(() =>
      root.render(
        <SearchField
          label="Search notes"
          value="draft"
          onValue={(next) => changed.push(next)}
          {...how}
        />,
      ),
    );
  render({ disabled: true });
  expect(clear()).toBeNull();
  render({ readOnly: true });
  expect(clear()).toBeNull();
  pressEscape();
  expect(changed).toEqual([]);
  render({});
  expect(clear()).not.toBeNull();
});

test("the quiet field, a sidebar's head's, is the same field: named, cleared, emptied by Escape", () => {
  act(() => root.render(<InLayer variant="quiet" />));
  const searchbox = () =>
    [...container.querySelectorAll<HTMLInputElement>("input")].find(
      (input) => input.type === "search" && input.getAttribute("aria-label") === "Search notes",
    );
  expect(searchbox()?.placeholder).toBe("Search notes");
  type("draft");
  act(() => clear()?.click());
  expect(searchbox()?.value).toBe("");
  expect(document.activeElement).toBe(searchbox());
  type("draft");
  pressEscape();
  expect(searchbox()?.value).toBe("");
  expect(closed).toBe(0);
  pressEscape();
  expect(closed).toBe(1);
});

test("a separate placeholder leaves the search and Clear named by their label", () => {
  act(() =>
    root.render(
      <SearchField
        label="Search notes"
        placeholder="Search"
        value="draft"
        onValue={() => {}}
        variant="quiet"
      />,
    ),
  );
  expect(field()?.placeholder).toBe("Search");
  expect(field()?.value).toBe("draft");
  expect(clear()).not.toBeNull();
});
