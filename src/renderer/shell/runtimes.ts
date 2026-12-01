import type { WindowLocation } from "@matter/ui/host";
import * as Atom from "effect/reactivity/Atom";
import type { QuarkRun } from "../../sdk/contracts.ts";
import { type LoadedUi, type Runtime, type ViewFailure, viewFailure } from "../quark-runtime.tsx";
import type { WindowId } from "../window-area.ts";

/** What failed in one run of a quark's UI, apart from its loading and its
 * binding: its Controller, and each window whose view failed. It holds for
 * that UI and run alone, so the quark starting again, or a new build,
 * starts it afresh, and nothing else clears it. */
interface Failures {
  readonly ui: LoadedUi;
  readonly run: QuarkRun;
  readonly controller?: string;
  readonly views: Readonly<Record<string, ViewFailure>>;
}

/** What each quark's loader last reported, and what failed since in the run
 * each stands at, by installation: each its own record, so a report from the loader, a binding
 * lost or bound again among them, never clears a failure. */
interface Reports {
  readonly loaded: Readonly<Record<string, Runtime>>;
  readonly failures: Readonly<Record<string, Failures>>;
}

/** What happens to a quark's UI in the window, named by its installation. */
export type RuntimeChange =
  /** Its loader reports where it stands, or with null that it is gone. */
  | { readonly loaded: string; readonly runtime: Runtime | null }
  /** Its Controller failed: its whole UI goes down. */
  | { readonly controllerFailed: string; readonly error: Error }
  /** Its view in `window` failed at `at`, which takes down that window
   * alone; with no error, it no longer stands failed there. */
  | {
      readonly viewFailed: string;
      readonly window: WindowId;
      readonly at: WindowLocation | null;
      readonly error: Error | null;
    };

/** What failed in the run `installation`'s UI stands at now, changed, keeping the rest. */
function failing(
  reports: Reports,
  installation: string,
  change: (now: Failures) => Failures,
): Reports {
  const runtime = reports.loaded[installation];
  if (runtime?.phase !== "ready") return reports;
  const { ui, run } = runtime;
  const before = reports.failures[installation];
  const now = before?.ui === ui && before.run === run ? before : { ui, run, views: {} };
  const next = change(now);
  return next === now
    ? reports
    : { ...reports, failures: { ...reports.failures, [installation]: next } };
}

function after(reports: Reports, change: RuntimeChange): Reports {
  if ("loaded" in change) {
    const { [change.loaded]: _gone, ...rest } = reports.loaded;
    const loaded = change.runtime ? { ...rest, [change.loaded]: change.runtime } : rest;
    return { ...reports, loaded };
  }
  if ("controllerFailed" in change)
    return failing(reports, change.controllerFailed, (now) => ({
      ...now,
      controller: change.error.message,
    }));
  const { window, at, error } = change;
  return failing(reports, change.viewFailed, (now) => {
    const { [window]: failed, ...others } = now.views;
    if (error) return { ...now, views: { ...others, [window]: viewFailure(error, at) } };
    return failed && failed.at === at ? { ...now, views: others } : now;
  });
}

/** The runtime as its windows read it: the loader's, with what failed in
 * the run it stands for. A Controller that failed takes the UI down. */
function withFailures(runtime: Runtime, failed: Failures | undefined): Runtime {
  if (
    !failed ||
    runtime.phase !== "ready" ||
    runtime.ui !== failed.ui ||
    runtime.run !== failed.run
  )
    return runtime;
  if (failed.controller !== undefined)
    return { phase: "error", error: failed.controller, ui: runtime.ui };
  return Object.keys(failed.views).length ? { ...runtime, failedViews: failed.views } : runtime;
}

const NONE: Reports = { loaded: {}, failures: {} };
const reportsAtom = Atom.keepAlive(Atom.make(NONE));

/**
 * Each quark UI's runtime, by installation, so one quark on two computers
 * is two: what its loader reports (loading,
 * ready with its binding's health, or failed) with what failed in that run
 * laid over it. A Controller that fails takes its quark's whole UI down; a
 * view that fails takes down its own window alone, until the window shows
 * another place or closes. Written with what happened (`RuntimeChange`).
 */
export const runtimesAtom = Atom.keepAlive(
  Atom.writable(
    (get): Readonly<Record<string, Runtime>> => {
      const { loaded, failures } = get(reportsAtom);
      return Object.fromEntries(
        Object.entries(loaded).map(([id, runtime]) => [id, withFailures(runtime, failures[id])]),
      );
    },
    (ctx, change: RuntimeChange) => ctx.set(reportsAtom, after(ctx.get(reportsAtom), change)),
  ),
);

/** One installation's runtime: the same object until its UI changes. */
export const runtimeAtom = Atom.family((installation: string) =>
  Atom.map(runtimesAtom, (runtimes) => runtimes[installation]),
);
