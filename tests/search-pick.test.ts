import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, expect, test, vi } from "vitest";
import { settled } from "../src/renderer/shell/main.ts";
import { shellValues } from "../src/renderer/shell/registry.tsx";
import { searchPickAtom } from "../src/renderer/shell/search-picks.ts";
import type { PaletteRun } from "../src/sdk/palette.ts";
import { desktopBridge, noPalette } from "./bridge-fixture.ts";
import { HERE } from "./window-fixture.ts";

// What the person sees of a pick: its toast, from start to end.
const { toasts, count } = vi.hoisted(() => ({ toasts: [] as string[], count: { next: 0 } }));
vi.mock("sonner", () => {
  const said = (kind: string) => (text: string, options?: { id?: unknown }) => {
    const id = options?.id ?? `toast-${++count.next}`;
    toasts.push(`${String(id)} ${kind}: ${text}`);
    return id;
  };
  return { toast: { loading: said("loading"), success: said("success"), error: said("error") } };
});
afterEach(() => {
  toasts.length = 0;
  count.next = 0;
});

const runOf = (entry: string): PaletteRun => ({ quark: "board", generation: 1, entry });

/** A page whose palette runs answer when the test says, each by its entry. */
function page() {
  const answers = new Map<
    string,
    (ran: { ok: true } | { ok: false; problem: { message: string } }) => void
  >();
  const bridge = desktopBridge({
    palette: {
      ...noPalette,
      run: (run) =>
        new Promise((resolve) => {
          answers.set(run.entry, resolve);
        }),
    },
  });
  const registry = AtomRegistry.make({ initialValues: shellValues(bridge) });
  const pick = (entry: string, label: string) =>
    settled(registry.get(searchPickAtom(HERE))({ kind: "operation", run: runOf(entry) }, label));
  return {
    pick,
    answer: (entry: string, ran: Parameters<NonNullable<ReturnType<typeof answers.get>>>[0]) =>
      answers.get(entry)?.(ran),
  };
}

test("a pick runs after the search box has closed, and says it is done where the person is", async () => {
  const { pick, answer } = page();
  const done = pick("archive", "Archive done cards");
  expect(toasts).toEqual(["toast-1 loading: Archive done cards…"]);
  answer("archive", { ok: true });
  expect(await done).toBeUndefined();
  expect(toasts.at(-1)).toBe("toast-1 success: Archive done cards: done");
});

test("two picks at once each say their own outcome, in their own toast", async () => {
  const { pick, answer } = page();
  const first = pick("archive", "Archive");
  const second = pick("sort", "Sort");
  answer("sort", { ok: false, problem: { message: "Sorting is busy." } });
  answer("archive", { ok: true });
  expect(await second).toEqual({ message: "Sorting is busy." });
  expect(await first).toBeUndefined();
  expect(toasts).toEqual([
    "toast-1 loading: Archive…",
    "toast-2 loading: Sort…",
    "toast-2 error: Sorting is busy.",
    "toast-1 success: Archive: done",
  ]);
});

test("a pick main refuses after the person has moved on says why in its toast", async () => {
  const bridge = desktopBridge({
    palette: {
      ...noPalette,
      run: async () => {
        throw {
          matterFailure: true,
          code: "PALETTE_STALE",
          message: "That changed while you were choosing.",
          guidance: "Search again.",
        };
      },
    },
  });
  const registry = AtomRegistry.make({ initialValues: shellValues(bridge) });
  const refused = await settled(
    registry.get(searchPickAtom(HERE))({ kind: "operation", run: runOf("archive") }, "Archive"),
  );
  expect(refused).toMatchObject({ code: "PALETTE_STALE" });
  expect(toasts.at(-1)).toBe("toast-1 error: That changed while you were choosing. Search again.");
});
