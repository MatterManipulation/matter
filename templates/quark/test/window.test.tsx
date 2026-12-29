// @vitest-environment jsdom
import { testClient, testWindowPort } from "@matter/testing";
import { act, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { ItemGone, List } from "../src/service.js";
import ui from "../ui/index.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const item = { id: "one", title: "One item", done: false, at: "2026-01-01T00:00:00.000Z" };

/** The window drawn over `run`, until `done`. */
async function drawn(run: ReturnType<typeof testWindowPort>) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const win = run.window(
    <Suspense>
      <ui.View client={testClient()} />
    </Suspense>,
  );
  await act(async () => root.render(win.element));
  return { container, done: () => act(async () => root.unmount()) };
}

test("a removal's answer is drawn after its row has gone", async () => {
  // Matter sends the list without the item before the removal's answer: here
  // the answer is the person's second removal of one item, already gone.
  const run = testWindowPort();
  run.fail(List.remove, new ItemGone());
  run.set(List.state, { items: [item] });
  const { container, done } = await drawn(run);
  const release = run.hold(List.remove);
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Remove One item"]')?.click(),
  );
  expect(run.callsOf(List.remove)).toEqual([{ ids: ["one"] }]);
  await act(async () => run.set(List.state, { items: [] }));
  expect(container.querySelector('[aria-label="Remove One item"]')).toBeNull();
  await act(async () => release());
  expect(container.textContent).toContain("Nothing changed: an item is no longer in the list.");
  await done();
});

test("Check all and Remove done each send the shown items in one call", async () => {
  const run = testWindowPort();
  run.fail(List.setDone, new ItemGone());
  run.set(List.state, { items: [{ ...item, done: true }] });
  const { container, done } = await drawn(run);
  const check = () => container.querySelector<HTMLButtonElement>('[aria-label="Check all"]');
  const removeDone = () => container.querySelector<HTMLButtonElement>('[aria-label="Remove done"]');
  // Off while nothing is left, saying why.
  expect(check()?.getAttribute("aria-description")).toBe("Nothing is left to check");
  await act(async () => check()?.click());
  expect(run.calls).toEqual([]);
  await act(async () =>
    run.set(List.state, {
      items: [
        { ...item, done: true },
        { ...item, id: "two" },
        { ...item, id: "three" },
      ],
    }),
  );
  await act(async () => check()?.click());
  expect(run.callsOf(List.setDone)).toEqual([{ ids: ["two", "three"], done: true }]);
  expect(container.textContent).toContain("Nothing changed: an item is no longer in the list.");
  await act(async () => removeDone()?.click());
  expect(run.callsOf(List.remove)).toEqual([{ ids: ["one"] }]);
  await done();
});
