import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { type InstalledQuark, InstalledQuarks } from "../home/registry.ts";
import { sourceView } from "../installer/fetch.ts";
import { installPreinstalledQuarks } from "../installer/preinstalled.ts";
import { type InstallerStatus, statusView, updateIn } from "../installer/status.ts";
import { displayPath } from "../program-path.ts";
import { quarkDataDir } from "../quark-host/data-folder.ts";
import type { QuarkManifest } from "../sdk/contracts.ts";
import type { InstalledQuarkSummary, QuarkSummary, QuarksSnapshot } from "../sdk/desktop.ts";
import { failureAccount, type Problem, problemAccount, problemOf } from "../sdk/errors.ts";
import { Rebuilds } from "./rebuilds.ts";

const ICON_LIMIT = 65_536;

/** The installed quarks as Matter runs them: a list that can't be read is
 * none, with why for the person (`error`) and for Matter's log (`report`). */
export interface Loaded {
  readonly quarks: InstalledQuark[];
  readonly error?: string;
  readonly report?: string;
}

/**
 * The set of quarks Matter runs: the installed packages in the home's
 * registry, each one built for another runtime marked as waiting to be built
 * again (`Rebuilds`). Read again for every change, so a change applies
 * without restarting Matter. As Matter starts, the quarks it comes with are
 * installed or updated first, and what installs and changes a crash ended
 * left is collected.
 */
export class QuarkSet extends Context.Service<
  QuarkSet,
  {
    /** The set as Matter started, which the quark host starts on. */
    readonly initial: Loaded;
    /** The set as it is written now. */
    readonly load: Effect.Effect<Loaded>;
    /** Why Matter couldn't install or update the quarks it comes with as it started. */
    readonly preinstalledProblems: readonly Problem[];
  }
>()("@matter/QuarkSet") {
  /** `preinstalled` is the folder of the quarks this Matter comes with, at the packages it built. */
  static readonly layer = (preinstalled: string) =>
    Layer.effect(
      QuarkSet,
      Effect.gen(function* () {
        const installed = yield* InstalledQuarks;
        const rebuilds = yield* Rebuilds;
        const preinstalledProblems = yield* installPreinstalledQuarks(preinstalled).pipe(
          Effect.catch((error) => Effect.succeed([problemOf(error)])),
        );
        for (const problem of preinstalledProblems) yield* Effect.logError(problemAccount(problem));
        const load = Effect.flatMap(installed.loadForMatter, (loaded) =>
          Effect.map(rebuilds.mark(loaded.quarks), (quarks) => ({ ...loaded, quarks })),
        );
        const initial = yield* load;
        // The person reads only that the list can't be read; why is the log's.
        if (initial.report) yield* Effect.logError(`${initial.error}: ${initial.report}`);
        yield* installed.collectInstallLeftovers.pipe(
          Effect.catch(({ cause }) =>
            Effect.logError(`Collecting what installs left failed: ${failureAccount(cause)}`),
          ),
        );
        // Packages the last run still ran when it quit, or left by a crash mid-change.
        if (!initial.error)
          yield* installed.collectPackages(initial.quarks.map((quark) => quark.revision));
        return QuarkSet.of({ initial, load, preinstalledProblems });
      }),
    );
}

/** A quark's icon as the page draws it, when its package has one it can read. */
const iconOf = (directory: string, icon: string) =>
  Effect.tryPromise(() => readFile(join(directory, icon))).pipe(
    Effect.map((svg) =>
      svg.byteLength <= ICON_LIMIT
        ? `data:image/svg+xml;base64,${svg.toString("base64")}`
        : undefined,
    ),
    // The page shows a blank glyph; the quark's own error explains the package.
    Effect.orElseSucceed(() => undefined),
  );

const summary = (
  directory: string,
  manifest: Pick<QuarkManifest, "id" | "title" | "version" | "description" | "icon">,
): Effect.Effect<QuarkSummary> =>
  Effect.map(iconOf(directory, manifest.icon), (icon) => ({
    id: manifest.id,
    title: manifest.title,
    version: manifest.version,
    summary: manifest.description,
    icon,
  }));

/** Where a quark's data lives, and that path as people read it. */
export const dataFolderOf = (home: string, quarkId: string) => {
  const path = quarkDataDir(home, quarkId);
  return { path, shown: displayPath(path) };
};

/** Whether the quark's data folder holds anything: one that can't be read
 * shows no folder, as one that is empty does. */
const holdsData = (home: string, quarkId: string) =>
  Effect.tryPromise(() => readdir(quarkDataDir(home, quarkId))).pipe(
    Effect.map((entries) => entries.length > 0),
    Effect.orElseSucceed(() => false),
  );

const installedSummary = (
  quark: InstalledQuark,
  home: string,
  installer: InstallerStatus,
): Effect.Effect<InstalledQuarkSummary> =>
  Effect.gen(function* () {
    const update = updateIn(installer, quark.manifest.id);
    return {
      ...(yield* summary(quark.directory, quark.manifest)),
      enabled: quark.enabled,
      installation: quark.installation,
      ...((yield* holdsData(home, quark.manifest.id))
        ? { dataFolder: dataFolderOf(home, quark.manifest.id).path }
        : {}),
      ...(quark.error ? { problem: quark.error } : {}),
      revision: quark.revision,
      source: sourceView(quark.source),
      ...(update && "commit" in update ? { update: { commit: update.commit } } : {}),
      ...(update && "upstream" in update
        ? { upstreamUpdate: { commit: update.upstream.commit, version: update.upstream.version } }
        : {}),
      ...(update && "problem" in update ? { updateProblem: update.problem } : {}),
      ...(update && "newer" in update ? { updateNeedsNewerMatter: true as const } : {}),
    };
  });

/** What the Quarks page shows of the set and the installer: the quarks with
 * their updates, and the installs building, waiting and failed. */
export const quarksSnapshot = (
  home: string,
  loaded: Loaded,
  installer: InstallerStatus,
  preinstalledProblems: readonly Problem[],
) =>
  Effect.gen(function* () {
    const { quarks, error } = loaded;
    const { building, failed, waiting } = statusView(installer);
    const snapshot: QuarksSnapshot = {
      installed: yield* Effect.forEach(
        quarks,
        (quark) => installedSummary(quark, home, installer),
        {
          concurrency: "unbounded",
        },
      ),
      ...(error ? { problem: error } : {}),
      ...(preinstalledProblems.length ? { preinstalledProblems: [...preinstalledProblems] } : {}),
      building,
      failed,
      ...(waiting.length ? { waiting } : {}),
    };
    return snapshot;
  });
