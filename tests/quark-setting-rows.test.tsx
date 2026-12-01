// @vitest-environment jsdom
// A quark's declared rows on its settings page: each takes what its quark
// takes, by the row's own schema, and holds its own failure and wait.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { QuarkSettings, type useQuarkSettings } from "../src/renderer/settings/QuarkSettings.tsx";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

type Row = NonNullable<QuarkDescriptor["manifest"]["settingRows"]>[number];
const rows: Row[] = [
  {
    key: "ratio",
    kind: "number",
    title: "Ratio",
    help: "How much.",
    min: 0,
    max: 1,
    default: 0.25,
  },
  { key: "mark", kind: "text", title: "Mark", help: "One mark.", maxLength: 1, default: "x" },
  { key: "sound", kind: "toggle", title: "Sound", help: "Play it.", default: false },
];
const quark: QuarkDescriptor = {
  installation: "probe-install",
  revision: "r1",
  enabled: true,
  status: "ready",
  run: 1,
  source: { kind: "folder", path: "/probe" },
  manifest: {
    id: "probe",
    title: "Probe",
    version: "1",
    kit: "2026.11.30.05",
    description: "Probe",
    icon: "icon.svg",
    operations: [],
    settingRows: rows,
  },
};

/** The page over values the test holds: each call is recorded, and answers
 * when the test settles it. */
function page(values: Record<string, unknown>) {
  const calls: { key: string; method: string; value?: unknown; settle(ok: boolean): void }[] = [];
  const draw = () => {
    const settings: ReturnType<typeof useQuarkSettings> = {
      live: Object.fromEntries(
        Object.entries(values).map(([key, value]) => [`${quark.installation}:${key}`, { value }]),
      ),
      changed: [],
      call: (_quark, row, method, value) =>
        new Promise<void>((resolve, reject) =>
          calls.push({
            key: row.key,
            method,
            value,
            settle: (ok) => {
              if (!ok) return reject(new Error(`${row.title} was refused.`));
              if (method === "reset") values[row.key] = row.default;
              else values[row.key] = value;
              resolve();
            },
          }),
        ),
    };
    root.render(<QuarkSettings quark={quark} settings={settings} />);
  };
  act(draw);
  return {
    calls,
    redraw: () => act(draw),
    /** Settles the newest call and draws what it changed. */
    settle: async (ok = true) => {
      await act(async () => calls.at(-1)?.settle(ok));
      act(draw);
    },
  };
}
const group = (name: string) =>
  [...container.querySelectorAll("fieldset")].find(
    (node) => node.querySelector(".matter-setting-name")?.textContent === name,
  ) as HTMLFieldSetElement;
const field = (name: string) => group(name).querySelector("input") as HTMLInputElement;
const alertIn = (name: string) => group(name).querySelector('[role="alert"]')?.textContent;
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.blur();
  });

test("a number row with no step takes a decimal in its range, as its quark does", async () => {
  const shown = page({ ratio: 0.25, mark: "x", sound: false });
  type(field("Ratio"), "0.5");
  expect(shown.calls).toMatchObject([{ key: "ratio", method: "set", value: 0.5 }]);
  expect(alertIn("Ratio")).toBeUndefined();
});

test("a text row counts characters as its quark does: one emoji is one", async () => {
  const shown = page({ ratio: 0.25, mark: "x", sound: false });
  // Not the browser's count, which is UTF-16's: it would stop at half an emoji.
  expect(field("Mark").hasAttribute("maxlength")).toBe(false);
  type(field("Mark"), "😀");
  expect(shown.calls).toMatchObject([{ key: "mark", method: "set", value: "😀" }]);
  await shown.settle();
  type(field("Mark"), "ab");
  expect(shown.calls).toHaveLength(1);
  expect(alertIn("Mark")).toBe("Mark takes at most 1 character.");
});

test("a refused draft keeps its reason in its own row while another row changes", async () => {
  const shown = page({ ratio: 0.25, mark: "x", sound: false });
  type(field("Ratio"), "5");
  expect(alertIn("Ratio")).toBe("Ratio takes a number from 0 to 1.");
  await act(async () => (group("Sound").querySelector('[role="switch"]') as HTMLElement).click());
  // The other row waits on its own: this one's field stays open meanwhile.
  expect(field("Ratio").disabled).toBe(false);
  await shown.settle();
  expect(alertIn("Ratio")).toBe("Ratio takes a number from 0 to 1.");
  expect(alertIn("Sound")).toBeUndefined();
  expect(field("Ratio").value).toBe("5");
});

test("a row's own call failing says so in that row", async () => {
  const shown = page({ ratio: 0.25, mark: "x", sound: false });
  type(field("Mark"), "y");
  await shown.settle(false);
  expect(alertIn("Mark")).toBe("Mark was refused.");
  expect(alertIn("Ratio")).toBeUndefined();
});
