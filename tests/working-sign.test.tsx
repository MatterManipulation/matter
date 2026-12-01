// @vitest-environment jsdom

import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { Working } from "../src/ui/index.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = "";
});

function draw(element: ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(element));
  return host;
}

test("a quark's work under way is a status named Working, or what it is doing", () => {
  const host = draw(
    <>
      <Working />
      <Working label="Syncing" />
    </>,
  );
  const statuses = [...host.querySelectorAll('[role="status"]')].map((sign) =>
    sign.getAttribute("aria-label"),
  );
  expect(statuses).toEqual(["Working", "Syncing"]);
});
