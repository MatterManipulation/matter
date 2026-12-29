// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ROWS_SHOWN } from "../src/ui/conversation/drawing.ts";
import type { Row } from "../src/ui/conversation/flow-types.ts";
import type { ConversationPlace } from "../src/ui/conversation/Transcript.tsx";
import { useVisibleRows } from "../src/ui/conversation/use-visible-rows.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

// Only the keys matter: these rows are counted, never drawn.
const rowsTo = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ key: `row-${index}` }) as Row);

let seen: ReturnType<typeof useVisibleRows>;
let root: ReturnType<typeof createRoot>;
function Probe({ rows, spot }: { rows: readonly Row[]; spot: ConversationPlace }) {
  seen = useVisibleRows({ rows, spot });
  return null;
}
const spot = {} as ConversationPlace;
const show = (rows: readonly Row[]) =>
  act(async () =>
    root.render(
      <StrictMode>
        <Probe rows={rows} spot={spot} />
      </StrictMode>,
    ),
  );
/** One frame and the slice it asks for. */
const slice = () => act(async () => vi.advanceTimersByTime(20));

beforeEach(() => {
  vi.useFakeTimers();
  // As Chromium says it; the test's own page takes any font.
  vi.stubGlobal("CSS", { supports: (name: string) => name === "overflow-anchor" });
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("a jump far up a long conversation draws a first part, then every row to the latest", async () => {
  await show(rowsTo(400));
  expect([seen.from, seen.to]).toEqual([400 - ROWS_SHOWN, 400]);

  await act(async () => seen.setFirst("row-0"));

  expect(seen.from).toBe(0);
  expect(seen.to).toBeLessThan(ROWS_SHOWN);
  let last = seen.to;
  for (let i = 0; i < 60 && seen.to < 400; i++) {
    await slice();
    expect(seen.to).toBeGreaterThan(last);
    last = seen.to;
  }
  expect([seen.from, seen.to]).toEqual([0, 400]);
});

test("rows that arrive, or are read in above, while a jump fills leave none undrawn", async () => {
  await show(rowsTo(400));
  await act(async () => seen.setFirst("row-100"));
  await slice();
  await show(rowsTo(410));
  await slice();
  const earlier = Array.from({ length: 30 }, (_, index) => ({ key: `older-${index}` }) as Row);
  const rows = [...earlier, ...rowsTo(410)];
  await show(rows);
  expect(rows[seen.from]?.key).toBe("row-100");

  for (let i = 0; i < 60; i++) await slice();

  expect(rows[seen.from]?.key).toBe("row-100");
  expect(seen.to).toBe(rows.length);
});

test("a short way up draws at once, with nothing left to fill", async () => {
  await show(rowsTo(400));
  await act(async () => seen.setFirst("row-345"));
  expect([seen.from, seen.to]).toEqual([345, 400]);
});

test.each([
  ["the browser doesn't hold the view as rows come in", () => false],
  ["it is Apple's, whatever it says", () => true],
])("a jump draws every row at once where %s", async (_, supports) => {
  vi.stubGlobal("CSS", { supports });
  await show(rowsTo(400));
  await act(async () => seen.setFirst("row-0"));
  expect([seen.from, seen.to]).toEqual([0, 400]);
});
