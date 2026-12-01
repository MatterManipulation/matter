// @vitest-environment jsdom
// `OnEach`: a list read everywhere, drawn one block per computer, each under
// `On`, so what a block reads and does is its computer's. Wherever another
// computer than the window's own is listed, each block is under its
// computer's name, in the list's order; the window's own alone has
// nothing added. A computer still reading says so under its name, one
// that couldn't be read says why, and a computer coming or going never
// mounts another's block again.
import * as Schema from "effect/Schema";
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { defineService } from "../src/sdk/service.ts";
import { OnEach, useComputer, useEverywhere } from "../src/sdk/window/everywhere.tsx";
import { testPeers, testWindowPort } from "../src/testing/index.ts";
import type { TestComputer } from "../src/testing/test-peers.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const devices = defineService("devices", { list: Schema.Array(Schema.String) });

/** Each block mounted, by its computer's name, in order. */
let mounted: string[] = [];
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  mounted = [];
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
});

/** One computer's devices, as `OnEach` gave them, and the computer a hook
 * inside the block answers for (`data-at`), its scope. */
function Block({ name, own, list }: { name: string; own: boolean; list: readonly string[] }) {
  useLayoutEffect(() => void mounted.push(name), [name]);
  return (
    <ul aria-label={`${name}${own ? " (own)" : ""}`} data-at={useComputer()?.name}>
      {list.map((device) => (
        <li key={device}>{device}</li>
      ))}
    </ul>
  );
}

function Devices({ level }: { level?: 3 }) {
  const everywhere = useEverywhere(devices.list);
  return (
    <section>
      <OnEach of={everywhere} {...(level ? { level } : {})}>
        {({ name, own, value }) => <Block name={name} own={own} list={value} />}
      </OnEach>
    </section>
  );
}

const mac = () => {
  const run = testWindowPort();
  run.set(devices.list, ["Pixel"]);
  return run;
};
const draw = (computers: readonly [TestComputer, ...TestComputer[]], level?: 3) =>
  act(async () => root.render(testPeers(computers).window(<Devices level={level} />).element));
const section = () => container.querySelector("section");
const names = (tag = "h2") => [...container.querySelectorAll(tag)].map((each) => each.textContent);

test("with one computer, its block alone, with no name and nothing around it", async () => {
  await draw([{ name: "mac", port: mac() }]);
  expect(names()).toEqual([]);
  expect([...(section()?.children ?? [])].map((each) => each.outerHTML)).toEqual([
    '<ul aria-label="mac (own)" data-at="mac"><li>Pixel</li></ul>',
  ]);
});

test("with the window's own run not bound, so no entry of its own, a sole other computer's block is under its name", async () => {
  const studio = testWindowPort();
  studio.set(devices.list, ["iPad"]);
  await draw([
    { name: "mac", port: mac(), reached: false },
    { name: "studio", port: studio },
  ]);
  expect(names()).toEqual(["studio"]);
  expect(section()?.textContent).toBe("studioiPad");
});

test("with several, each under its name, in the list's order; one still reading says so, then shows its own", async () => {
  const studio = testWindowPort();
  await draw([
    { name: "mac", port: mac() },
    { name: "studio", port: studio },
  ]);
  expect(names()).toEqual(["mac", "studio"]);
  // The waiting line: its dots stand where the ellipsis was (`WaitingLine`).
  expect(container.querySelector('[role="status"]')?.textContent).toBe("Loading");
  expect(section()?.textContent).toBe("macPixelstudioLoading");
  await act(async () => studio.set(devices.list, ["iPad"]));
  expect(section()?.textContent).toBe("macPixelstudioiPad");
  const studios = container.querySelector('ul[aria-label="studio"]');
  expect([studios?.textContent, studios?.getAttribute("data-at")]).toEqual(["iPad", "studio"]);
  expect(container.querySelector('ul[aria-label="mac (own)"]')?.getAttribute("data-at")).toBe(
    "mac",
  );
});

test("one that couldn't be read says why under its name", async () => {
  const studio = testWindowPort();
  studio.lose(devices.list, { code: "QUARK_STOPPED", message: "Devices stopped on studio." });
  await draw([
    { name: "mac", port: mac() },
    { name: "studio", port: studio },
  ]);
  expect(names()).toEqual(["mac", "studio"]);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Devices stopped on studio.");
});

test("a second computer coming and going never mounts the first's block again", async () => {
  const studio = testWindowPort();
  studio.set(devices.list, ["iPad"]);
  const own = { name: "mac", port: mac() };
  // The Studio's run not bound as the window opens, then bound, then not.
  await draw([own, { name: "studio", port: studio, reached: false }]);
  await draw([own, { name: "studio", port: studio }]);
  expect(names()).toEqual(["mac", "studio"]);
  await draw([own, { name: "studio", port: studio, reached: false }]);
  expect(names()).toEqual([]);
  expect(mounted).toEqual(["mac", "studio"]);
});

/** What the kit says of computers not reached, each line once. */
const awayLines = () =>
  [...container.querySelectorAll('[role="status"]')].map((each) => each.textContent);

test("another computer away has its line once, under its name and over its last read, its block never mounted again; the window's own, whose line is over the window, has none", async () => {
  const studio = testWindowPort();
  studio.set(devices.list, ["iPad"]);
  const computers = testPeers([
    { name: "mac", port: mac() },
    { name: "studio", port: studio },
  ]);
  await act(async () => root.render(computers.window(<Devices />).element));
  let back = () => {};
  await act(async () => {
    back = computers.away("studio");
  });
  expect(awayLines()).toEqual(["Can't reach studio now."]);
  expect(section()?.textContent).toBe("macPixelstudioCan't reach studio now.iPad");
  await act(async () => back());
  expect(section()?.textContent).toBe("macPixelstudioiPad");
  await act(async () => {
    back = computers.away("mac");
  });
  expect(awayLines()).toEqual([]);
  expect(section()?.textContent).toBe("macPixelstudioiPad");
  expect(mounted).toEqual(["mac", "studio"]);
});

test("another computer that went away before it was read has its line alone, with no wait that can't end", async () => {
  const studio = testWindowPort();
  const computers = testPeers([
    { name: "mac", port: mac() },
    { name: "studio", port: studio },
  ]);
  const back = computers.away("studio");
  await act(async () => root.render(computers.window(<Devices />).element));
  expect(section()?.textContent).toBe("macPixelstudioCan't reach studio now.");
  await act(async () => back());
  expect(section()?.textContent).toBe("macPixelstudioLoading");
});

test("the names' heading level is the caller's", async () => {
  await draw(
    [
      { name: "mac", port: mac() },
      { name: "studio", port: mac() },
    ],
    3,
  );
  expect(names("h3")).toEqual(["mac", "studio"]);
  expect(names("h2")).toEqual([]);
});

/** A drop target for `name`'s devices, and the computer a hook inside it
 * answers for (`data-at`), its scope. */
function Drop({ name }: { name: string }) {
  return (
    <span className="drop" data-at={useComputer()?.name}>
      Drop on {name}
    </span>
  );
}

/** Each computer's devices with a drop target on its name line. */
function Droppable() {
  const everywhere = useEverywhere(devices.list);
  return (
    <section>
      <OnEach of={everywhere} beside={({ name }) => <Drop name={name} />}>
        {({ name, own, value }) => <Block name={name} own={own} list={value} />}
      </OnEach>
    </section>
  );
}

test("what a ready computer's block puts on its name line is drawn there, apart from the name", async () => {
  const studio = testWindowPort();
  await act(async () =>
    root.render(
      testPeers([
        { name: "mac", port: mac() },
        { name: "studio", port: studio },
      ]).window(<Droppable />).element,
    ),
  );
  const drops = () =>
    [...container.querySelectorAll(".drop")].map((each) => [
      each.textContent,
      each.getAttribute("data-at"),
      each.closest(".matter-computer-line")?.querySelector("h2")?.textContent,
    ]);
  // A computer still reading has no line's worth to add.
  expect(drops()).toEqual([["Drop on mac", "mac", "mac"]]);
  await act(async () => studio.set(devices.list, ["iPad"]));
  expect(drops()).toEqual([
    ["Drop on mac", "mac", "mac"],
    ["Drop on studio", "studio", "studio"],
  ]);
  // The heading names the computer alone.
  expect(names()).toEqual(["mac", "studio"]);
});

test("a block and its name line are told whether computers are named, by the rule OnEach names by", async () => {
  const told: string[] = [];
  function Told() {
    const everywhere = useEverywhere(devices.list);
    return (
      <OnEach
        of={everywhere}
        beside={({ name, named }) => {
          told.push(`beside ${name} ${named}`);
          return null;
        }}
      >
        {({ name, named }) => {
          told.push(`${name} ${named}`);
          return null;
        }}
      </OnEach>
    );
  }
  const studio = testWindowPort();
  studio.set(devices.list, ["iPad"]);
  await act(async () =>
    root.render(testPeers([{ name: "mac", port: mac() }]).window(<Told />).element),
  );
  expect(told.at(-1)).toBe("mac false");
  told.length = 0;
  await act(async () =>
    root.render(
      testPeers([
        { name: "mac", port: mac(), reached: false },
        { name: "studio", port: studio },
      ]).window(<Told />).element,
    ),
  );
  expect(told).toEqual(["beside studio true", "studio true"]);
});
