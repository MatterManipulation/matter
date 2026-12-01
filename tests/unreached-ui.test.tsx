// @vitest-environment jsdom
// `useUnreached`: the computers that run the window's quark at its source
// and aren't reached now, as Matter's line over the window names them; the
// window's own when it is the one away; none when all are reached.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { On, useComputer, useUnreached } from "../src/sdk/window/everywhere.tsx";
import { testPeers, testWindowPort } from "../src/testing/index.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
});

/** The computers not reached, as `on:name`, or `all reached`. */
function Unreached() {
  const unreached = useUnreached();
  return (
    <output>
      {unreached.length
        ? unreached.map(({ on, name }) => `${on}:${name}`).join(", ")
        : "all reached"}
    </output>
  );
}
/** The computer a part is drawn for, and whether it is reached. */
function Reached() {
  const computer = useComputer();
  return <output>{`${computer?.name} ${computer?.reached ? "reached" : "unreached"}`}</output>;
}

const said = () => [...container.querySelectorAll("output")].map((each) => each.textContent);

test("useUnreached names the other computer while it is away, the window's own when it is, and none once all are back", async () => {
  const computers = testPeers([
    { name: "mac", port: testWindowPort() },
    { name: "studio", port: testWindowPort() },
  ]);
  await act(async () => root.render(computers.window(<Unreached />).element));
  expect(said()).toEqual(["all reached"]);
  let back = () => {};
  await act(async () => {
    back = computers.away("studio");
  });
  expect(said()).toEqual(["studio:studio"]);
  await act(async () => back());
  expect(said()).toEqual(["all reached"]);
  await act(async () => {
    back = computers.away("mac");
  });
  expect(said()).toEqual(["mac:mac"]);
  await act(async () => back());
  expect(said()).toEqual(["all reached"]);
});

test("under testPeers, a part of a computer held away sees it unreached, and the window's list names it", async () => {
  const computers = testPeers([
    { name: "mac", port: testWindowPort() },
    { name: "studio", port: testWindowPort() },
  ]);
  await act(async () => {
    computers.away("mac");
  });
  await act(async () =>
    root.render(
      computers.window(
        <>
          <Reached />
          <On on={"studio" as never}>
            <Reached />
            <Unreached />
          </On>
        </>,
      ).element,
    ),
  );
  // Inside the Studio's On too, the list is the window's.
  expect(said()).toEqual(["mac unreached", "studio reached", "mac:mac"]);
});

test("a computer whose run isn't bound yet is named, as the page's line names one not ready", async () => {
  const computers = testPeers([
    { name: "mac", port: testWindowPort() },
    { name: "studio", port: testWindowPort(), reached: false },
  ]);
  await act(async () => root.render(computers.window(<Unreached />).element));
  expect(said()).toEqual(["studio:studio"]);
});

test("with no window around it, nothing is unreached", async () => {
  await act(async () => root.render(<Unreached />));
  expect(said()).toEqual(["all reached"]);
});
