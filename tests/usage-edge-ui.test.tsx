// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { Usage } from "../src/ui/conversation/Usage.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
test("known plan limits leave a visible Usage button before context usage arrives", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <Usage running={false} quota={{ state: "ok", windows: [], extraUsage: false }} />,
      ),
    );
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Usage"]');
    expect(button?.textContent).toBe("Usage");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test("Usage takes focus when opened and returns it on Escape", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Usage running={false} usage={{ used: 10, size: 100 }} />));
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Usage"]');
    button?.focus();
    await act(async () => button?.click());
    const panel = container.querySelector('[role="dialog"][aria-label="Usage"]');
    expect(document.activeElement).toBe(panel);
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(button);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test("a reading with no limits but a note shows the note under its agent", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <Usage
          running={false}
          engine={{ id: "antigravity", name: "Antigravity" }}
          quota={{
            state: "ok",
            windows: [],
            extraUsage: false,
            note: "Update Antigravity to 1.5.22 or newer to see limits.",
          }}
        />,
      ),
    );
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Usage"]');
    await act(async () => button?.click());
    const panel = container.querySelector('[role="dialog"][aria-label="Usage"]');
    expect(panel?.textContent).toBe(
      "AntigravityUpdate Antigravity to 1.5.22 or newer to see limits.",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
