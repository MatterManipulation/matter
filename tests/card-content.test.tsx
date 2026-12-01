// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { UserMessage } from "../src/ui/conversation/MessageRows.tsx";
import { TurnFold } from "../src/ui/conversation/TurnFold.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

test("every scheduled message has a heading before its words, even after its schedule was removed", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    for (const schedule of ["Scheduled", "Scheduled · Weekdays at 10:30 AM"]) {
      await act(async () =>
        root.render(
          <UserMessage text="Plan my week with me" schedule={schedule} showSource={() => false} />,
        ),
      );
      expect(container.textContent?.split(schedule)).toHaveLength(2);
      expect(container.textContent?.indexOf(schedule)).toBeGreaterThanOrEqual(0);
      expect(container.textContent?.indexOf(schedule)).toBeLessThan(
        container.textContent?.indexOf("Plan my week with me") ?? -1,
      );
    }
    await act(async () =>
      root.render(<UserMessage text="My own words" showSource={() => false} />),
    );
    expect(container.textContent).not.toContain("Scheduled");
  } finally {
    await act(async () => root.unmount());
  }
});

test("a completed turn names earlier failures as attempts and leaves its steps to open", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <TurnFold
          id="t1"
          took={3000}
          fold={{
            steps: [],
            summary: [{ text: "Start a subagent", count: 2, failed: 1, declined: 0 }],
          }}
        />,
      ),
    );
    const fold = container.querySelector('button[aria-expanded="false"]');
    expect(fold?.textContent).toContain("1 failed attempt");
    expect(fold?.textContent).not.toContain("Start a subagent failed");
    await act(async () => fold?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(container.querySelector('button[aria-expanded="true"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});
