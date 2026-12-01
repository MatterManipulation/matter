// @vitest-environment jsdom
// `useComputer`: the computer a part is drawn for, by name, and whether the
// person is at it: the `On` around, else the window's own; nothing where
// nothing says. It reads no state of any computer's run.

import { type QuarkRuns, QuarkRunsContext, QuarkWindowContext } from "@matter/ui/host";
import * as Schema from "effect/Schema";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { defineService } from "../src/sdk/service.ts";
import { On, useComputer, useEverywhere, useHere } from "../src/sdk/window/everywhere.tsx";
import { testPeers, testWindowPort } from "../src/testing/index.ts";
import { internalPortOf } from "../src/testing/window-port.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const devices = defineService("devices", { list: Schema.Array(Schema.String) });

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
});

/** The computer the part is drawn for, as `name here|away`, or `nowhere`. */
function Where() {
  const computer = useComputer();
  return (
    <output>
      {computer ? `${computer.name} ${computer.here ? "here" : "away"}` : "nowhere"}
      {useHere() === (computer?.here ?? false) ? "" : " (useHere disagrees)"}
    </output>
  );
}

/** The other computer's `on`, as the window reaches it. */
function OnOther({ children }: { children: ReactNode }) {
  const other = useEverywhere(devices.list).find((each) => !each.own);
  return other ? <On on={other.on}>{children}</On> : null;
}

const said = () => [...container.querySelectorAll("output")].map((each) => each.textContent);

test("useComputer names the window's own computer, and under On the computer it draws for", async () => {
  const studio = testWindowPort();
  studio.set(devices.list, []);
  const computers = testPeers([
    { name: "mac", port: testWindowPort() },
    { name: "studio", port: studio },
  ]);
  await act(async () =>
    root.render(
      computers.window(
        <>
          <Where />
          <OnOther>
            <Where />
          </OnOther>
        </>,
      ).element,
    ),
  );
  expect(said()).toEqual(["mac here", "studio away"]);
});

test("where nothing says, there is no computer and the person isn't at one", async () => {
  await act(async () => root.render(<Where />));
  expect(said()).toEqual(["nowhere"]);
});

test("useComputer answers its on, name, icon and here alone, the same object while they stay", async () => {
  const studio = testWindowPort();
  studio.set(devices.list, []);
  const computers = testPeers([
    { name: "mac", port: testWindowPort() },
    { name: "studio", port: studio },
  ]);
  const answers: unknown[] = [];
  function Kept() {
    answers.push(useComputer());
    return null;
  }
  const page = () =>
    computers.window(
      <OnOther>
        <Kept />
      </OnOther>,
    ).element;
  await act(async () => root.render(page()));
  await act(async () => root.render(page()));
  expect(answers.at(-1)).toEqual({
    on: "studio",
    name: "studio",
    icon: "desktop",
    here: false,
    reached: true,
  });
  expect(Object.keys(answers.at(-1) as object)).toEqual(["on", "name", "icon", "here", "reached"]);
  expect(answers.length).toBeGreaterThan(1);
  expect(new Set(answers).size).toBe(1);
});

/** Whether the computer the part is drawn for is reached, as `name reached|unreached`. */
function Reached() {
  const computer = useComputer();
  return (
    <output>
      {computer ? `${computer.name} ${computer.reached ? "reached" : "unreached"}` : ""}
    </output>
  );
}

test("useComputer says whether the window's own computer is reached, away and back, its on the same all along, its entry kept", async () => {
  const mac = testWindowPort();
  mac.set(devices.list, []);
  const studio = testWindowPort();
  studio.set(devices.list, []);
  const computers = testPeers([
    { name: "mac", port: mac },
    { name: "studio", port: studio },
  ]);
  const ons = new Set<unknown>();
  function On_() {
    ons.add(useComputer()?.on);
    return null;
  }
  function Entries() {
    return (
      <p>
        {useEverywhere(devices.list)
          .map((each) => each.name)
          .join(", ")}
      </p>
    );
  }
  await act(async () =>
    root.render(
      computers.window(
        <>
          <Reached />
          <On_ />
          <Entries />
        </>,
      ).element,
    ),
  );
  expect(said()).toEqual(["mac reached"]);
  let back = () => {};
  await act(async () => {
    back = computers.away("mac");
  });
  expect(said()).toEqual(["mac unreached"]);
  // The window's own computer away keeps its entry, as the page does.
  expect(container.querySelector("p")?.textContent).toBe("mac, studio");
  await act(async () => back());
  expect(said()).toEqual(["mac reached"]);
  expect([...ons]).toEqual(["mac"]);
});

test("reached follows the page's runs as they change, nothing else drawn again", async () => {
  const run = internalPortOf(testWindowPort());
  let kind: "reached" | "waiting" = "reached";
  const heard = new Set<() => void>();
  const runs: QuarkRuns = {
    nameOf: () => "This computer",
    runOf: () =>
      kind === "reached" ? { kind, port: run, revision: "r1" } : { kind, revision: "r1" },
    subscribe: (changed) => {
      heard.add(changed);
      return () => void heard.delete(changed);
    },
  };
  const page = (
    <QuarkRunsContext.Provider value={runs}>
      <QuarkWindowContext.Provider value={run}>
        <Reached />
      </QuarkWindowContext.Provider>
    </QuarkRunsContext.Provider>
  );
  await act(async () => root.render(page));
  expect(said()).toEqual(["This computer reached"]);
  await act(async () => {
    kind = "waiting";
    for (const changed of heard) changed();
  });
  expect(said()).toEqual(["This computer unreached"]);
});

test("under On, useComputer says that computer is reached; away, that it isn't, and back, it is reached again", async () => {
  const studio = testWindowPort();
  studio.set(devices.list, []);
  const computers = testPeers([
    { name: "mac", port: testWindowPort() },
    { name: "studio", port: studio },
  ]);
  const page = () =>
    computers.window(
      <On on={"studio" as never}>
        <Reached />
      </On>,
    ).element;
  await act(async () => root.render(page()));
  expect(container.textContent).toBe("studio reached");
  let back = () => {};
  await act(async () => {
    back = computers.away("studio");
  });
  expect(container.textContent).toBe("studio unreached");
  await act(async () => back());
  expect(container.textContent).toBe("studio reached");
});

test("with a port and no page around it, useComputer says nothing of reached", async () => {
  const run = internalPortOf(testWindowPort());
  const answers: unknown[] = [];
  function Kept() {
    answers.push(useComputer());
    return null;
  }
  await act(async () =>
    root.render(<QuarkWindowContext.Provider value={run}>{<Kept />}</QuarkWindowContext.Provider>),
  );
  expect(answers.at(-1)).toBeDefined();
  expect(answers.at(-1)).not.toHaveProperty("reached");
});
