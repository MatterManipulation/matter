import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { packKit } from "../scripts/kit-build.mjs";
import { type Extraction, prepareKit } from "../src/installer/kit.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";

/** Packs the test kit into a fresh temporary folder of the calling suite's own,
 * after root `global-setup.ts` has built `@matter/sdk` and `@matter/testing`. */
export async function packTestKit() {
  const folder = await mkdtemp(join(tmpdir(), "matter-test-kit-"));
  const dispose = () =>
    Effect.runPromise(
      removeTree(folder).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
  try {
    await packKit(folder);
  } catch (error) {
    await dispose();
    throw error;
  }
  return { folder, dispose };
}

/** Prepares the kit `archive` carries into `home`, as Matter's start does:
 * its extraction recorded by `track` (nowhere, unless the test watches), and
 * ended, as a quit ends it, when `signal` aborts. */
export const prepareKitAt = (
  home: string,
  archive: string,
  {
    track = () => () => {},
    signal,
    extraction = "matter",
  }: { track?: (pid: number) => () => void; signal?: AbortSignal; extraction?: Extraction } = {},
) =>
  Effect.runPromise(
    prepareKit(home, archive, process.execPath, extraction).pipe(
      Effect.provideService(ProcessLedger, ledgerOf(track)),
    ),
    signal ? { signal } : {},
  );
