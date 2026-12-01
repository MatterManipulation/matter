// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { QuarkLog } from "../src/renderer/QuarkLog.tsx";
import { logLine } from "../src/sdk/log-entries.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const CLOCK = { format: "24h" } as const;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  // Only the waits: dates stay real.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

/** Main's side of the log, as the tab reaches it: what is on disk, and what is written next. */
function channel(initial: string[]) {
  let listener: ((quarkId: string, line: string) => void) | undefined;
  return {
    read: async () => initial,
    subscribe(next: (quarkId: string, line: string) => void) {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
    /** A line main tells, and the moment the tab takes to show what came. */
    write: async (quarkId: string, line: string) => {
      await act(async () => listener?.(quarkId, line));
      await act(async () => vi.advanceTimersByTime(250));
    },
  };
}

const rows = () =>
  [...container.querySelectorAll('[role="log"] > div')].map((row) => row.textContent ?? "");
const type = (label: string, text: string) =>
  act(async () => {
    const field = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
    if (!field) throw new Error(`No ${label}`);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
const choose = (label: string) =>
  act(async () => {
    const option = [...container.querySelectorAll("label")].find(
      (item) => item.textContent === label,
    );
    option?.querySelector("input")?.click();
  });

test("a quark's log reads newest last, live, with a search and a level filter", async () => {
  const log = channel([
    '2026-10-04T20:59:01.123Z info deployed web-app {"env":"production"}',
    "2026-10-04T20:59:02.000Z warn token expires soon",
  ]);
  await act(async () => root.render(<QuarkLog quarkId="board" channel={log} clock={CLOCK} />));
  // Each line: when, how serious, what it says.
  expect(rows()).toEqual([
    expect.stringMatching(/Info\s*deployed web-app \{"env":"production"\}$/),
    expect.stringMatching(/Warning\s*token expires soon$/),
  ]);
  // Another quark's lines aren't this log's.
  await log.write("aws", "2026-10-04T21:00:00.000Z error role refused");
  await log.write("board", "2026-10-04T21:00:01.000Z error deploy failed");
  expect(rows()).toHaveLength(3);

  await type("Search the log", "DEPLOY");
  expect(rows().map((row) => row.includes("deploy"))).toEqual([true, true]);
  await type("Search the log", "");
  await choose("Errors");
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toContain("deploy failed");
  await type("Search the log", "nothing like it");
  // No line shows, and the log says so rather than standing blank.
  expect(rows()).toEqual([]);
  expect(container.querySelector('[role="log"]')?.textContent).not.toBe("");
});

test("a quark that hasn't logged shows no log to search, and says so", async () => {
  await act(async () =>
    root.render(<QuarkLog quarkId="board" channel={channel([])} clock={CLOCK} />),
  );
  expect(container.querySelector('[role="log"]')).toBeNull();
  expect(container.querySelector('input[aria-label="Search the log"]')).toBeNull();
  expect(container.textContent).not.toBe("");
});

test("a message reads as it was logged: its line breaks as breaks, a written \\n as written", async () => {
  const written = logLine(
    new Date("2026-10-04T20:59:01.123Z"),
    "info",
    "matched /a\\nb/ in C:\\new\nthen stopped",
    undefined,
  ).trimEnd();
  // One line on disk, whatever the message held.
  expect(written.split("\n")).toHaveLength(1);
  await act(async () =>
    root.render(<QuarkLog quarkId="board" channel={channel([written])} clock={CLOCK} />),
  );
  expect(rows()[0]).toMatch(/matched \/a\\nb\/ in C:\\new\nthen stopped$/);
});
