// @vitest-environment jsdom
// Renaming by hand or by the agent, as every quark's row offers it
// (`useRename`, `src/ui/rename.tsx`).

import { type NamingRan, useRename } from "@matter/ui";
import { act, useRef, useState } from "react";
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

interface Problem {
  readonly message: string;
}
/** An answer the test gives when it chooses. */
const later = () => {
  let answer: (ran: NamingRan<Problem>) => void = () => {};
  const asked = new Promise<NamingRan<Problem>>((resolve) => {
    answer = resolve;
  });
  return { asked, answer };
};

/** A row as a quark draws it: its name, or the field, and the two entries. */
function Row({
  start,
  nameByAgent,
  kept,
}: {
  start: string;
  nameByAgent: () => Promise<NamingRan<Problem>>;
  kept: string[];
}) {
  const [name, setName] = useState(start);
  const back = useRef<HTMLSpanElement>(null);
  const renaming = useRename({
    name,
    label: "Thread title",
    focusBack: back,
    rename: (next) => {
      kept.push(next);
      setName(next);
    },
    nameByAgent,
  });
  return (
    <div>
      {renaming.field ?? (
        <span ref={back} tabIndex={-1} data-name="" aria-busy={renaming.naming}>
          {name}
        </span>
      )}
      {renaming.entries.map((entry) => (
        <button key={entry.label} type="button" disabled={entry.disabled} onClick={entry.onSelect}>
          {entry.label}
        </button>
      ))}
      {/* Another window renames it. */}
      <button type="button" onClick={() => setName("Renamed elsewhere")}>
        Elsewhere
      </button>
      {renaming.problem && <p role="alert">{renaming.problem.message}</p>}
    </div>
  );
}

const button = (label: string) =>
  [...container.querySelectorAll("button")].find((each) => each.textContent === label);
const shownName = () => container.querySelector("[data-name]")?.textContent;
const field = () => container.querySelector<HTMLInputElement>('input[aria-label="Thread title"]');
const press = (label: string) => act(async () => button(label)?.click());
const type = (text: string) =>
  act(async () => {
    const input = field();
    if (!input) throw new Error("no field");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const key = (name: string) =>
  act(async () => {
    field()?.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
  });

const draw = (nameByAgent: () => Promise<NamingRan<Problem>>, kept: string[] = []) =>
  act(async () => root.render(<Row start="Old name" nameByAgent={nameByAgent} kept={kept} />));

test("Rename… makes the name a field: Enter keeps what was typed, trimmed", async () => {
  const kept: string[] = [];
  await draw(() => new Promise(() => {}), kept);
  await press("Rename…");
  expect(field()?.value).toBe("Old name");
  expect(document.activeElement).toBe(field());
  await type("  New name  ");
  await key("Enter");
  expect(kept).toEqual(["New name"]);
  expect(field()).toBeNull();
  expect(shownName()).toBe("New name");
  // The keyboard is back on the name, drawn again where the field was.
  expect(document.activeElement).toBe(container.querySelector("[data-name]"));
});

test("Escape keeps the old name, and an empty or unchanged one asks nothing", async () => {
  const kept: string[] = [];
  await draw(() => new Promise(() => {}), kept);
  await press("Rename…");
  await type("Something else");
  await key("Escape");
  expect(shownName()).toBe("Old name");
  await press("Rename…");
  await type("   ");
  await key("Enter");
  await press("Rename…");
  await key("Enter");
  expect(kept).toEqual([]);
});

test("leaving the field keeps what was typed", async () => {
  const kept: string[] = [];
  await draw(() => new Promise(() => {}), kept);
  await press("Rename…");
  await type("Left behind");
  await act(async () => field()?.blur());
  expect(kept).toEqual(["Left behind"]);
});

test("while the agent names it, its entry says so and asks nothing more; then its name is kept", async () => {
  const kept: string[] = [];
  const { asked, answer } = later();
  let asks = 0;
  await draw(() => {
    asks++;
    return asked;
  }, kept);
  await press("Generate name");
  expect(button("Naming…")?.disabled).toBe(true);
  expect(container.querySelector("[data-name]")?.getAttribute("aria-busy")).toBe("true");
  await press("Naming…");
  expect(asks).toBe(1);
  await act(async () => answer({ ok: true, value: "The agent's name" }));
  expect(kept).toEqual(["The agent's name"]);
  expect(shownName()).toBe("The agent's name");
  expect(button("Generate name")?.disabled).toBe(false);
});

test("a rename by hand while the agent names it wins: the late answer is dropped", async () => {
  const kept: string[] = [];
  const { asked, answer } = later();
  await draw(() => asked, kept);
  await press("Generate name");
  await press("Rename…");
  await type("Mine");
  await key("Enter");
  await act(async () => answer({ ok: true, value: "Too late" }));
  expect(kept).toEqual(["Mine"]);
  expect(shownName()).toBe("Mine");
});

test("a rename from elsewhere while the agent names it drops the answer too", async () => {
  const kept: string[] = [];
  const { asked, answer } = later();
  await draw(() => asked, kept);
  await press("Generate name");
  await press("Elsewhere");
  // Asked about a name no longer shown, it no longer reads as naming.
  expect(button("Generate name")?.disabled).toBe(false);
  await act(async () => answer({ ok: true, value: "Too late" }));
  expect(kept).toEqual([]);
  expect(shownName()).toBe("Renamed elsewhere");
});

test("when the agent can't name it, the name stays and its own words say why", async () => {
  const kept: string[] = [];
  const { asked, answer } = later();
  await draw(() => asked, kept);
  await press("Generate name");
  await act(async () =>
    answer({ ok: false, problem: { message: "No agent can give a quick answer right now." } }),
  );
  expect(kept).toEqual([]);
  expect(shownName()).toBe("Old name");
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "No agent can give a quick answer right now.",
  );
  // A rename by hand puts the failure away.
  await press("Rename…");
  await type("Mine");
  await key("Enter");
  expect(container.querySelector('[role="alert"]')).toBeNull();
});
