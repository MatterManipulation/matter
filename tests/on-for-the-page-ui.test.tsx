// @vitest-environment jsdom
// `on` names a computer's installation of the quark for the page's life:
// `<On>` given one whose computer is away draws on; one whose run isn't bound
// draws Matter's quiet line in its place, saying which computer, and its
// children once it is; a new
// run under the same `on` draws them anew, as nothing of what the run before
// answered is the new one's, and the same run keeps them.
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { On, type On as OnKey } from "../src/sdk/window/everywhere.tsx";
import { testPeers, testWindowPort } from "../src/testing/index.ts";
import type { TestComputer } from "../src/testing/test-peers.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let mounted: number;
beforeEach(() => {
  mounted = 0;
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
});

function Studio() {
  useLayoutEffect(() => {
    mounted += 1;
  }, []);
  return <p>Studio's plans</p>;
}

const mac = testWindowPort();
/** The window on the Mac, with the Studio as `studio` says, a row of its drawn under `On`. */
const draw = (studio: Omit<TestComputer, "name">) =>
  act(async () =>
    root.render(
      testPeers([
        { name: "mac", port: mac },
        { name: "studio", ...studio },
      ]).window(
        <On on={"studio" as OnKey}>
          <Studio />
        </On>,
      ).element,
    ),
  );

test("an on whose computer goes away keeps what it draws, mounted once, through its return", async () => {
  const computers = testPeers([
    { name: "mac", port: mac },
    { name: "studio", port: testWindowPort() },
  ]);
  const page = computers.window(
    <On on={"studio" as OnKey}>
      <Studio />
    </On>,
  ).element;
  await act(async () => root.render(page));
  let back = () => {};
  await act(async () => {
    back = computers.away("studio");
  });
  expect(container.textContent).toBe("Studio's plans");
  await act(async () => back());
  expect(container.textContent).toBe("Studio's plans");
  expect(mounted).toBe(1);
});

test("an on whose run isn't bound draws the same line, then its children once it is", async () => {
  const port = testWindowPort();
  await draw({ port, reached: false });
  expect(container.textContent).toBe("Can't reach studio now.");
  await draw({ port });
  expect(container.textContent).toBe("Studio's plans");
});

test("a new run under the same on draws its children anew; the same run keeps them", async () => {
  const first = testWindowPort();
  await draw({ port: first });
  await draw({ port: first });
  expect(mounted).toBe(1);
  await draw({ port: testWindowPort() });
  expect(mounted).toBe(2);
});
