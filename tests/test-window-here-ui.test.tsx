// @vitest-environment jsdom
// A window a test draws on `testWindowPort` alone is at its computer, as the
// person at their own Matter is: `useHere` is true and `useComputer` names
// one computer, with no `testPeers`. Matter's own port says nothing of the
// kind: where Matter doesn't say it (a settings page, the Controller), the
// person isn't there.
import { QuarkWindowContext } from "@matter/ui/host";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { backendlessPort } from "../src/renderer/window-port.ts";
import { useComputer, useHere } from "../src/sdk/window/everywhere.tsx";
import { testWindowPort } from "../src/testing/index.ts";
import { internalPortOf } from "../src/testing/window-port.ts";
import type { QuarkWindowPort } from "../src/ui/port.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Where() {
  const computer = useComputer();
  return (
    <output>{`${useHere() ? "here" : "away"} · ${computer ? "one computer" : "none"}`}</output>
  );
}

async function drawnOn(port: QuarkWindowPort) {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QuarkWindowContext.Provider value={port}>
        <Where />
      </QuarkWindowContext.Provider>,
    ),
  );
  const said = container.textContent;
  await act(async () => root.unmount());
  return said;
}

test("a test's window on its port alone is at its computer", async () => {
  expect(await drawnOn(internalPortOf(testWindowPort()))).toBe("here · one computer");
});

test("on Matter's own port, where nothing else says, the person isn't there", async () => {
  expect(await drawnOn(backendlessPort("sky"))).toBe("away · none");
});
