import { afterEach } from "vitest";

/** A rename the system is doing, held until the test lets it go, or made to
 * fail: where a write can no longer be called back. A test file that uses it
 * mocks `node:fs/promises` with `renaming`:
 *
 *   vi.mock("node:fs/promises", async (original) =>
 *     (await import("./held-rename.ts")).renaming(await original()));
 */
export const renames: {
  before: ((to: string) => Promise<void>) | undefined;
  removing: ((path: string) => void) | undefined;
} = { before: undefined, removing: undefined };
// Set for one test: the next one renames as usual.
afterEach(() => {
  renames.before = undefined;
  renames.removing = undefined;
});

export const renaming = (actual: typeof import("node:fs/promises")) => ({
  ...actual,
  rename: async (from: string, to: string) => {
    await renames.before?.(to);
    return actual.rename(from, to);
  },
  rm: (path: string, options?: Parameters<typeof actual.rm>[1]) => {
    renames.removing?.(path);
    return actual.rm(path, options);
  },
});

/** Holds the first rename onto a path `matches`: `entered` once it is asked,
 * and it goes on at `release`. `cleanedUnder` says whether anything beside
 * that path (the copy being renamed) was asked to be removed while it was
 * held: what a write that could be called back there would do. */
export function holdRename(matches: (to: string) => boolean) {
  let enter = () => {};
  let release = () => {};
  const entered = new Promise<void>((done) => {
    enter = done;
  });
  const released = new Promise<void>((done) => {
    release = done;
  });
  let held: string | undefined;
  let holding = false;
  let cleaned = false;
  renames.before = async (to) => {
    if (held !== undefined || !matches(to)) return;
    held = to;
    holding = true;
    enter();
    await released;
    holding = false;
  };
  renames.removing = (path) => {
    if (holding && held !== undefined && path.startsWith(held)) cleaned = true;
  };
  return { entered, release, cleanedUnder: () => cleaned };
}
