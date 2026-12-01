// @vitest-environment jsdom
import { testClient, testFrame, testWindowPort } from "@matter/testing";
import { act, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { Counter, commands } from "../src/service.js";
import ui from "../ui/index.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("its command focuses the button, which adds one", async () => {
  const run = testWindowPort();
  run.set(Counter.value, 2);
  const frame = testFrame();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const win = run.window(
    <Suspense>
      <ui.View client={testClient()} />
    </Suspense>,
  );
  await act(async () => root.render(frame.wrap(win.element)));
  expect(container.querySelector("output")?.textContent).toBe("2");
  const button = [...container.querySelectorAll("button")].find(
    (each) => each.textContent === "Add one",
  );
  await act(async () => frame.runCommand(commands.focus));
  expect(document.activeElement).toBe(button);
  await act(async () => button?.click());
  expect(run.callsOf(Counter.increment)).toHaveLength(1);
  await act(async () => root.unmount());
  container.remove();
});
