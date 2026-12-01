// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CommandBlock } from "@matter/ui";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vitest";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

test("a CommandBlock a quark draws outside any conversation, in a dialog say, takes its own rules", async () => {
  const style = document.createElement("style");
  style.textContent = readFileSync(resolve("src/renderer/styles/conversation.css"), "utf8");
  document.head.append(style);
  const dialog = document.createElement("dialog");
  dialog.style.display = "flex";
  dialog.style.width = "200px";
  document.body.append(dialog);
  const root = createRoot(dialog);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    dialog.remove();
    style.remove();
  });
  await act(async () =>
    root.render(
      <CommandBlock
        language="shell"
        code={`git commit -m '${"A long change description ".repeat(20)}'`}
        owner={{ kind: "matter" }}
      />,
    ),
  );
  const block = dialog.querySelector<HTMLElement>(".conversation-code");
  const wrap = dialog.querySelector<HTMLButtonElement>('button[aria-label="Wrap"]');
  const pre = dialog.querySelector<HTMLElement>("pre");
  if (!block || !wrap || !pre) throw new Error("The command block is incomplete");
  // The standalone block must shrink in a flex/grid row and scroll a long
  // command internally. Matching a selector alone allowed empty rules to pass.
  expect(getComputedStyle(block).minWidth).toBe("0px");
  expect(getComputedStyle(pre).overflowX).toBe("auto");
  expect(getComputedStyle(pre).whiteSpace).toBe("pre");
  expect(getComputedStyle(wrap).cursor).toBe("pointer");
});
