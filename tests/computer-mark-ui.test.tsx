// @vitest-environment jsdom
// A computer's icon in a quark's window: `ComputerMark` draws it alone,
// named by the computer's name; `useComputer` and each entry of
// `useEverywhere` give it, and `OnEach` draws it beside each block's name.
import { ComputerMark } from "@matter/ui";
import * as Schema from "effect/Schema";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { COMPUTER_ICONS } from "../src/sdk/computer-icons.ts";
import { defineService } from "../src/sdk/service.ts";
import { OnEach, useComputer, useEverywhere } from "../src/sdk/window/everywhere.tsx";
import { testPeers, testWindowPort } from "../src/testing/index.ts";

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

/** What a computer's glyph draws, to tell one kind's from another's. */
const drawing = (at: Element | null) => at?.querySelector("svg")?.innerHTML;

test("each kind is its own glyph, named by the computer's name and nothing of its kind", async () => {
  await act(async () =>
    root.render(
      COMPUTER_ICONS.map((icon) => (
        <ComputerMark key={icon} computer={{ name: `Studio ${icon}`, icon }} />
      )),
    ),
  );
  const marks = COMPUTER_ICONS.map((icon) =>
    container.querySelector(`[role="img"][aria-label="Studio ${icon}"]`),
  );
  expect(marks.every((mark) => mark !== null)).toBe(true);
  expect(new Set(marks.map(drawing)).size).toBe(COMPUTER_ICONS.length);
  // The glyph inside says nothing more to a screen reader.
  expect(marks[0]?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
});

test("useComputer and each entry of useEverywhere give the computer's icon, and OnEach draws it beside its name", async () => {
  const mac = testWindowPort();
  mac.set(devices.list, ["Pixel"]);
  const studio = testWindowPort();
  studio.set(devices.list, ["iPad"]);
  function Devices() {
    const everywhere = useEverywhere(devices.list);
    return (
      <section>
        <output>{everywhere.map(({ name, icon }) => `${name} ${icon}`).join(", ")}</output>
        <OnEach of={everywhere}>{({ value }) => <Here list={value} />}</OnEach>
      </section>
    );
  }
  function Here({ list }: { list: readonly string[] }) {
    const computer = useComputer();
    return computer ? (
      <p>
        <ComputerMark computer={computer} />
        {list.join(", ")}
      </p>
    ) : null;
  }
  await act(async () =>
    root.render(
      testPeers([
        { name: "mac", icon: "laptop", port: mac },
        { name: "studio", icon: "server", port: studio },
      ]).window(<Devices />).element,
    ),
  );
  expect(container.querySelector("output")?.textContent).toBe("mac laptop, studio server");
  const heading = (name: string) =>
    [...container.querySelectorAll("h2")].find((each) => each.textContent === name) ?? null;
  const mark = (name: string) => container.querySelector(`p [role="img"][aria-label="${name}"]`);
  expect(drawing(mark("studio"))).not.toBe(drawing(mark("mac")));
  // The heading's glyph is the block's computer's, beside its name.
  expect(drawing(heading("mac"))).toBe(drawing(mark("mac")));
  expect(drawing(heading("studio"))).toBe(drawing(mark("studio")));
});
