// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { YouSettings } from "../src/renderer/YouSettings.tsx";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import type { Person } from "../src/sdk/person.ts";
import { desktopBridge } from "./bridge-fixture.ts";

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

/** Settings → You for `person`, keeping each save main is asked for. */
async function you(person: Person, onChange?: DesktopBridge["person"]["onChange"]) {
  const saved: Person[] = [];
  const bridge = desktopBridge({
    person: {
      snapshot: person,
      ...(onChange && { onChange }),
      save: async (next) => {
        saved.push(next);
        return next;
      },
    },
  });
  await act(async () =>
    root.render(
      <ShellAtoms bridge={bridge}>
        <YouSettings />
      </ShellAtoms>,
    ),
  );
  return saved;
}
const word = (label: string) =>
  container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`) as HTMLInputElement;
const codes = () =>
  container.querySelector<HTMLButtonElement>(
    '[role="switch"][aria-label="I write code"]',
  ) as HTMLButtonElement;
function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
test("You shows named fields and a switch, leaving absent answers unsaved until edited", async () => {
  await you({ name: "Sam", work: "I make things", codes: true });
  expect(word("Name").value).toBe("Sam");
  expect(word("What you do").value).toBe("I make things");
  expect(codes().getAttribute("aria-checked")).toBe("true");
  expect(container.textContent).toContain("Your agents read this to know who they work for.");
  await act(async () => root.unmount());
  root = createRoot(container);
  const saved = await you({});
  expect(word("Name").value).toBe("");
  expect(word("What you do").value).toBe("");
  expect(codes().getAttribute("aria-checked")).toBe("false");
  expect(saved).toEqual([]);
});

test("You saves a field when left and the switch when pressed, preserving the personal record", async () => {
  const saved = await you({ name: "Sam", codes: true });
  await act(async () => type(word("What you do"), "I make things"));
  expect(saved).toEqual([]);
  await act(async () =>
    word("What you do").dispatchEvent(new FocusEvent("focusout", { bubbles: true })),
  );
  expect(saved.at(-1)).toEqual({ name: "Sam", work: "I make things", codes: true });
  await act(async () => codes().click());
  expect(saved.at(-1)).toEqual({ name: "Sam", work: "I make things", codes: false });
  await act(async () => type(word("Name"), " "));
  await act(async () => word("Name").dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  expect(saved.at(-1)).toEqual({ work: "I make things", codes: false });
});

test("You shows personal details saved on another page while it stays open", async () => {
  let send = (_: Person) => {};
  const saved = await you({ name: "Sam", codes: true }, (listener) => {
    send = listener;
    return () => {};
  });
  await act(async () => send({ name: "Ada", work: "Compilers", codes: false }));
  expect(word("Name").value).toBe("Ada");
  expect(word("What you do").value).toBe("Compilers");
  expect(codes().getAttribute("aria-checked")).toBe("false");
  expect(saved).toEqual([]);
});
