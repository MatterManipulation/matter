// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { GluonBox } from "../src/ui/index.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Inside Matter, the box is its owner's slot: view-slot-ui draws it, fill included.
test("a held box outside Matter, as in a quark's own tests, says it shows inside Matter", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const gluon = {
    quark: { id: "notes", installation: "notes-1", title: "Notes" },
    kind: "note",
    id: "one",
    title: "First",
  };
  try {
    await act(async () => root.render(<GluonBox gluon={gluon} fill />));
    expect(container.textContent).toBe("Gluons show inside Matter.");
  } finally {
    await act(async () => root.unmount());
  }
});
