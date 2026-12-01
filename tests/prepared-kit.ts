import * as Effect from "effect/Effect";
import { type Extraction, prepareKit } from "../src/installer/kit.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";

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
