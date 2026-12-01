// @vitest-environment jsdom
// The parts quarks drew by hand five times over: an icon-only button, and a
// menu of actions on Matter's own popover.

import { Button, Icon, IconFrame, TextAreaField, TextField, usePopoverMenu } from "@matter/ui";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const Glyph = () => <svg data-glyph="" aria-hidden="true" viewBox="0 0 10 10" />;

test("a button with an icon and no label of its own is square, named by its aria-label", async () => {
  await act(async () =>
    root.render(
      <>
        <Button icon={<Glyph />} aria-label="Close tab" />
        <Button icon={<Glyph />}>Share</Button>
      </>,
    ),
  );
  const [alone, labelled] = container.querySelectorAll("button");
  expect(alone?.getAttribute("aria-label")).toBe("Close tab");
  expect(alone?.hasAttribute("data-icon-only")).toBe(true);
  expect(alone?.querySelector("[data-glyph]")).not.toBeNull();
  expect(labelled?.hasAttribute("data-icon-only")).toBe(false);
  expect(labelled?.textContent).toBe("Share");
  // The icon comes before the label.
  expect(labelled?.firstElementChild?.querySelector("[data-glyph]")).not.toBeNull();
});

test("an invalid field says so to assistive technology, not only in colour", async () => {
  await act(async () =>
    root.render(
      <>
        <TextField aria-label="Day" invalid />
        <TextAreaField aria-label="Note" invalid />
        <TextField aria-label="Name" />
      </>,
    ),
  );
  const [day, name] = container.querySelectorAll("input");
  expect(day?.getAttribute("aria-invalid")).toBe("true");
  expect(container.querySelector("textarea")?.getAttribute("aria-invalid")).toBe("true");
  expect(name?.hasAttribute("aria-invalid")).toBe(false);
});

/** A menu of actions as a quark draws one with Matter's popover. */
function Actions({ ran }: { ran: string[] }) {
  const { open, setOpen, wrap, trigger, close, onKeyDown } = usePopoverMenu();
  return (
    <span ref={wrap}>
      <Button ref={trigger} aria-expanded={open} onClick={() => setOpen(!open)}>
        More
      </Button>
      {open && (
        <div role="menu" className="matter-menu" onKeyDown={onKeyDown}>
          {["Rename", "Delete"].map((name) => (
            <button
              key={name}
              type="button"
              role="menuitem"
              onClick={() => {
                ran.push(name);
                close();
              }}
            >
              {name}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

test("a quark's menu of actions on Matter's popover: arrows move, a pick runs, Escape closes back to its button", async () => {
  const ran: string[] = [];
  await act(async () => root.render(<Actions ran={ran} />));
  const more = container.querySelector("button");
  await act(async () => more?.click());
  const items = () => [...container.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  expect(document.activeElement).toBe(items()[0]);
  const key = (name: string) =>
    act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
      );
    });
  await key("ArrowDown");
  expect(document.activeElement).toBe(items()[1]);
  await key("Escape");
  expect(items()).toEqual([]);
  expect(document.activeElement).toBe(more);
  await act(async () => more?.click());
  await act(async () => items()[1]?.click());
  expect(ran).toEqual(["Delete"]);
  expect(document.activeElement).toBe(more);
});

/** A menu whose middle item, or first, can't be picked now. */
function Some({ disabled }: { disabled: readonly string[] }) {
  const { open, setOpen, wrap, trigger, onKeyDown } = usePopoverMenu();
  return (
    <span ref={wrap}>
      <Button ref={trigger} onClick={() => setOpen(!open)}>
        More
      </Button>
      {open && (
        <div role="menu" className="matter-menu" onKeyDown={onKeyDown}>
          {["First", "Unavailable", "Last"].map((name) => (
            <button key={name} type="button" role="menuitem" disabled={disabled.includes(name)}>
              {name}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

test("a menu's disabled items are passed over by the arrows, Home and End, and by its opening focus", async () => {
  const key = (name: string) =>
    act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
      );
    });
  const focused = () => document.activeElement?.textContent;
  await act(async () => root.render(<Some disabled={["Unavailable"]} />));
  await act(async () => container.querySelector("button")?.click());
  expect(focused()).toBe("First");
  await key("ArrowDown");
  expect(focused()).toBe("Last");
  await key("ArrowUp");
  expect(focused()).toBe("First");
  await key("End");
  expect(focused()).toBe("Last");
  await act(async () => root.render(<Some disabled={["First"]} />));
  await key("Escape");
  await act(async () => container.querySelector("button")?.click());
  expect(focused()).toBe("Unavailable");
  await key("Home");
  expect(focused()).toBe("Unavailable");
});

test("registry and custom glyphs name standalone images and hide decorative ones", async () => {
  await act(async () =>
    root.render(
      <>
        <Icon name="check" label="Saved" />
        <Icon name="delete" />
        <IconFrame label="Split below">
          <path d="M3 12h18" />
        </IconFrame>
        <IconFrame>
          <path d="M3 12h18" />
        </IconFrame>
      </>,
    ),
  );
  expect(
    [...container.querySelectorAll('[role="img"]')].map((image) =>
      image.getAttribute("aria-label"),
    ),
  ).toEqual(["Saved", "Split below"]);
  expect(container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(2);
  expect(container.querySelector('[role="img"][aria-hidden]')).toBeNull();
});
