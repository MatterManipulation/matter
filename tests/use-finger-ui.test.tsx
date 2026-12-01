// @vitest-environment jsdom
// `useFinger` from `@matter/ui`: whether the pointer is a finger
// (`pointer: coarse`), Matter's own rule, kept current as it changes, so a
// quark's part follows the same pointer Matter's do.
import { useFinger } from "@matter/ui";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The page's pointer, a finger or not, as `matchMedia` answers for it. */
function pointer(coarse: boolean) {
  const heard = new Set<() => void>();
  const list = {
    get matches() {
      return coarse;
    },
    addEventListener: (_: string, changed: () => void) => void heard.add(changed),
    removeEventListener: (_: string, changed: () => void) => void heard.delete(changed),
  };
  window.matchMedia = (query: string) => {
    if (query !== "(pointer: coarse)") throw new Error(`asked ${query}`);
    return list as unknown as MediaQueryList;
  };
  return (now: boolean) => {
    coarse = now;
    for (const changed of heard) changed();
  };
}

function Pointer() {
  return <output>{useFinger() ? "finger" : "mouse"}</output>;
}

test("useFinger says a finger, and follows the pointer as it changes", async () => {
  const change = pointer(true);
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<Pointer />));
  expect(container.textContent).toBe("finger");
  await act(async () => change(false));
  expect(container.textContent).toBe("mouse");
  await act(async () => root.unmount());
});
