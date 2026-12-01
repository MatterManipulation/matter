// @vitest-environment jsdom
import { testWindowPort } from "@matter/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { ConversationFixture } from "../ui/conversation.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

test("a quark draws its agent's conversation, which says outside Matter that it can't read it", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  document.body.append(container);
  try {
    await act(async () =>
      root.render(
        testWindowPort().window(<ConversationFixture />, {
          quark: { id: "conversation-ui", installation: "test" },
        }).element,
      ),
    );
    expect(container.querySelector('[aria-label="Message Writer"]')).not.toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Matter's agent controls are unavailable.",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
