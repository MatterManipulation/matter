// @vitest-environment jsdom
import { MenuField } from "@matter/ui";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { typeAhead } from "../src/ui/menu.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

test("typed letters go to the next option starting with them; one letter again moves on", () => {
  const names = ["System (4:30 PM)", "12-hour", "24-hour", "Sound", "Sound and notification"];
  expect(typeAhead(names, -1, "s")).toBe(0);
  expect(typeAhead(names, 0, "s")).toBe(3);
  expect(typeAhead(names, 3, "ss")).toBe(4);
  expect(typeAhead(names, 4, "s")).toBe(0);
  // More letters keep the option they found while it still fits.
  expect(typeAhead(names, 3, "so")).toBe(3);
  expect(typeAhead(names, 3, "sound a")).toBe(4);
  expect(typeAhead(names, 0, "2")).toBe(2);
  expect(typeAhead(names, 0, "x")).toBeUndefined();
  expect(typeAhead([], -1, "a")).toBeUndefined();
});

let root: Root;
let container: HTMLDivElement;
const picked: string[] = [];
const OPTIONS = [
  { value: "off", label: "Off" },
  { value: "notification", label: "Notification" },
  { value: "sound", label: "Sound" },
  { value: "both", label: "Sound and notification, a label long enough to be cut short" },
] as const;
function Field() {
  const [value, setValue] = useState<(typeof OPTIONS)[number]["value"]>("notification");
  return (
    <>
      <MenuField
        label="When an agent finishes"
        value={value}
        options={OPTIONS}
        onChange={(next) => {
          picked.push(next);
          setValue(next);
        }}
      />
      <button type="button">After</button>
    </>
  );
}
beforeEach(async () => {
  picked.length = 0;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<Field />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const field = () => container.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]');
const list = () => container.querySelector('[role="listbox"]');
const focused = () => document.activeElement?.textContent;
const press = (key: string) =>
  act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
const open = () =>
  act(async () => {
    field()?.focus();
    field()?.click();
  });

test("the field shows its value and opens on the chosen option, checked", async () => {
  expect(field()?.getAttribute("aria-label")).toBe("When an agent finishes");
  expect(field()?.textContent).toBe("Notification");
  expect(list()).toBeNull();
  await open();
  expect(list()?.getAttribute("aria-label")).toBe("When an agent finishes");
  expect(focused()).toContain("Notification");
  const chosen = container.querySelector('[role="option"][aria-selected="true"]');
  expect(chosen?.textContent).toBe("Notification");
  const long = [...container.querySelectorAll('[role="option"]')].at(-1);
  expect(long?.getAttribute("title")).toBe(OPTIONS[3].label);
});

test("arrows go round, Home and End to the ends, letters to a name, and Enter picks", async () => {
  await open();
  await press("ArrowDown");
  expect(focused()).toBe("Sound");
  await press("ArrowDown");
  await press("ArrowDown");
  expect(focused()).toBe("Off");
  await press("ArrowUp");
  expect(focused()).toContain("Sound and notification");
  await press("Home");
  expect(focused()).toBe("Off");
  await press("End");
  expect(focused()).toContain("Sound and notification");
  await press("n");
  expect(focused()).toBe("Notification");
  await press("ArrowDown");
  // Pressing a key on a button clicks it in a browser; here the click stands for Enter.
  await act(async () => (document.activeElement as HTMLElement).click());
  expect(picked).toEqual(["sound"]);
  expect(list()).toBeNull();
  expect(document.activeElement).toBe(field());
  expect(field()?.textContent).toBe("Sound");
});

test("Escape and Tab close it with the focus back on its button, choosing nothing", async () => {
  for (const key of ["Escape", "Tab"]) {
    await open();
    await press("ArrowDown");
    await press(key);
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(field());
  }
  expect(picked).toEqual([]);
});

test("a disabled field cannot open, and becoming disabled closes an open menu", async () => {
  const draw = (disabled: boolean) =>
    act(async () =>
      root.render(
        <MenuField
          label="Profile"
          value="one"
          options={[{ value: "one", label: "One" }]}
          disabled={disabled}
          onChange={(next) => picked.push(next)}
        />,
      ),
    );
  await draw(true);
  await open();
  expect(field()?.disabled).toBe(true);
  expect(list()).toBeNull();
  await draw(false);
  await open();
  expect(list()).not.toBeNull();
  await draw(true);
  expect(list()).toBeNull();
  expect(picked).toEqual([]);
});

test("fifty options keep their labels and values; keys skip a disabled placeholder and reach the last choice", async () => {
  await act(async () =>
    root.render(
      <>
        <label htmlFor="profile">Profile</label>
        <p id="hint">Choose where to look.</p>
        <MenuField
          id="profile"
          aria-describedby="hint"
          label="Profile"
          value=""
          options={[
            { value: "", label: "Choose one", disabled: true },
            ...Array.from({ length: 50 }, (_, i) => ({
              value: `p${i}`,
              label: `Profile ${i + 1}`,
            })),
          ]}
          onChange={(next) => picked.push(next)}
        />
      </>,
    ),
  );
  expect(field()?.labels?.[0]?.textContent).toBe("Profile");
  expect(
    document.getElementById(field()?.getAttribute("aria-describedby") ?? "")?.textContent,
  ).toBe("Choose where to look.");
  await open();
  expect(container.querySelectorAll('[role="option"]').length).toBe(51);
  expect(focused()).toBe("Profile 1");
  await press("ArrowUp");
  expect(focused()).toBe("Profile 50");
  await press("Home");
  expect(focused()).toBe("Profile 1");
  await press("End");
  expect(focused()).toBe("Profile 50");
  await act(async () => (document.activeElement as HTMLButtonElement).click());
  expect(picked).toEqual(["p49"]);
});
