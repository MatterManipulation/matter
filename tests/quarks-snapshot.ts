import * as Effect from "effect/Effect";
import { InstalledQuarks } from "../src/home/registry.ts";
import { type InstallerStatus, noStatus } from "../src/installer/status.ts";
import type { Problem } from "../src/sdk/errors.ts";
import { type Loaded, quarksSnapshot } from "../src/server/quarks.ts";
import { runOnHome } from "./home.ts";

/** The quarks installed in `home`, as Matter loads them. */
export const loadedOn = (home: string): Promise<Loaded> =>
  runOnHome(home, InstalledQuarks.layer)(InstalledQuarks.use((quarks) => quarks.loadForMatter));

/** What the Quarks page shows of `home`, with the quarks Matter came with
 * that couldn't be installed and the installer's status. */
export const snapshotOn = async (
  home: string,
  problems: readonly Problem[] = [],
  installer: InstallerStatus = noStatus,
) => Effect.runPromise(quarksSnapshot(home, await loadedOn(home), installer, problems));
