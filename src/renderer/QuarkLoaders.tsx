import { useAtomSet, useAtomValue } from "@effect/atom-react/Hooks";
import type { WindowLocation } from "@matter/ui/host";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type Connection,
  type Connections,
  connectionOf,
  isKept,
  type PlacedState,
} from "./connections.ts";
import { quarkRuns } from "./quark-runs.ts";
import {
  ContributionBoundary,
  hasUi,
  type LoadQuark,
  QuarkLoader,
  QuarkScope,
  type Runtime,
  runs,
} from "./quark-runtime.tsx";
import { sameSource } from "./same-source.ts";
import { clientAtom } from "./shell/clients.ts";
import { everyQuarkAtom, framedQuarksAtom, saidQuarksAtom } from "./shell/matter-state.ts";
import { connectionsAtom } from "./shell/registry.tsx";
import { runtimesAtom } from "./shell/runtimes.ts";
import type { WindowId } from "./window-area.ts";

/**
 * The quarks the page holds and what runs of them: every held computer's
 * quarks as said and as the device kept them, each loaded UI (`runtimesAtom`)
 * and how it changes, the runs each `on` names (`QuarkRunsContext`), a quark's
 * log and the client its UI is handed.
 */
export function useQuarkRuntimes({
  registry,
  held,
  state,
}: {
  registry: AtomRegistry.AtomRegistry;
  held: Connections;
  /** The page's own computer's state, once it said it. */
  state: PlacedState | null;
}) {
  // A quark's log is on its own computer, through that computer's connection.
  const writeQuarkLog = useCallback(
    (installation: string, line: string) => {
      const quark = registry.get(everyQuarkAtom).find((each) => each.installation === installation);
      const connection = quark && connectionOf(registry.get(connectionsAtom), quark.computer);
      if (quark && connection)
        void connection.matter.quarkLogs.write(quark.manifest.id, line).catch(() => {});
    },
    [registry],
  );
  const runtimes = useAtomValue(runtimesAtom);
  const changeRuntime = useAtomSet(runtimesAtom);
  const updateRuntime = useCallback(
    (installation: string, runtime: Runtime | null) =>
      changeRuntime({ loaded: installation, runtime }),
    [changeRuntime],
  );
  const markViewFailure = useCallback(
    (installation: string, window: WindowId, at: WindowLocation | null, error: Error | null) =>
      changeRuntime({ viewFailed: installation, window, at, error }),
    [changeRuntime],
  );
  const quarks = useMemo(() => state?.quarks.filter((quark) => quark.enabled) ?? [], [state]);
  const everyQuark = useAtomValue(everyQuarkAtom);
  // The page's answers by `on`, for its life: read from what it holds now,
  // and told once that changed, which a lasting call waiting for its run hears.
  const saidQuarks = useAtomValue(saidQuarksAtom);
  // What the device kept of each computer not said in this run: a window's
  // quark is told such a computer may hold its things (`unreadOf`).
  const framedQuarks = useAtomValue(framedQuarksAtom);
  const keptQuarks = useMemo(() => framedQuarks.filter(isKept), [framedQuarks]);
  const pageNow = useRef({ held, said: saidQuarks, runtimes });
  pageNow.current = { held, said: saidQuarks, runtimes };
  const [runsByOn] = useState(() => quarkRuns(() => pageNow.current));
  useEffect(() => runsByOn.changed(), [runsByOn, held, saidQuarks, runtimes]);
  /** The quarks with a UI: only they have windows and a place in the nucleus's menu. */
  const withUi = useMemo(() => quarks.filter(hasUi), [quarks]);
  /** The client a quark's UI is handed, by its installation: the same one for the page's life. */
  const clientOf = useCallback(
    (installation: string) => registry.get(clientAtom(installation)),
    [registry],
  );
  return {
    writeQuarkLog,
    runtimes,
    changeRuntime,
    updateRuntime,
    markViewFailure,
    quarks,
    everyQuark,
    saidQuarks,
    keptQuarks,
    runsByOn,
    withUi,
    clientOf,
  };
}

/** The quark runtimes of a page, as `useQuarkRuntimes` gives them. */
type QuarkRuntimes = ReturnType<typeof useQuarkRuntimes>;

/**
 * Each held quark's UI, loaded from its own computer, and the Controllers of
 * this window's own computer's quarks while they run.
 */
export function QuarkLoaders({
  runtimes: { everyQuark, withUi, runtimes, updateRuntime, changeRuntime, clientOf },
  held,
  loadQuark,
  isHere,
}: {
  runtimes: QuarkRuntimes;
  held: Connections;
  loadQuark: LoadQuark;
  /** Whether `connection` is this window's own computer's (`isHere`). */
  isHere(connection: Connection): boolean;
}) {
  const loadable = everyQuark.filter(
    (quark) =>
      quark.enabled && (hasUi(quark) || quark.manifest.settingRows?.length) && !quark.rebuild,
  );
  return (
    <>
      {/* A quark Matter is building again has no UI of this Matter's to load yet.
          One with no UI is bound where it declares settings rows, which
          Settings reads through its run's port. A peer computer running the same
          source reuses the already-loaded module and stylesheets of an earlier
          computer in this list (this computer first, so borrowing is acyclic),
          binding its run's port at once without fetching or executing a second copy. */}
      {loadable.map((quark, index) => {
        const connection = connectionOf(held, quark.computer);
        if (!connection) return null;
        const donor = hasUi(quark)
          ? loadable.slice(0, index).find((earlier) => {
              if (
                !hasUi(earlier) ||
                earlier.installation === quark.installation ||
                (earlier.styleUrls?.length ?? 0) !== (quark.styleUrls?.length ?? 0) ||
                !sameSource(earlier, quark)
              )
                return false;
              const loaded = runtimes[earlier.installation];
              return loaded !== undefined && loaded.phase !== "error" && loaded.ui !== undefined;
            })
          : undefined;
        const sharedUi = donor ? runtimes[donor.installation]?.ui?.module : undefined;
        return (
          <QuarkLoader
            key={`${quark.installation}:${quark.rendererUrl}`}
            descriptor={quark}
            bridge={connection.matter}
            loadQuark={loadQuark}
            sharedUi={sharedUi}
            onRuntime={updateRuntime}
          />
        );
      })}
      {withUi.map((quark) => {
        const runtime = runtimes[quark.installation];
        const Controller = runtime?.ui?.module.default.Controller;
        // Drawn only while the quark runs, so it starts afresh after a
        // restart, and only in Matter's own window, for its own computer's
        // quarks (`isHere`): what a backend asks of a window is answered
        // once, by that computer's own window, never by a browser page of
        // it, a phone, or another computer's page.
        const connection = connectionOf(held, quark.computer);
        return Controller &&
          connection &&
          isHere(connection) &&
          runtime?.phase === "ready" &&
          runs(quark, runtime) ? (
          <ContributionBoundary
            key={`controller:${quark.installation}`}
            quark={quark.installation}
            title={quark.manifest.title}
            onError={(error) => changeRuntime({ controllerFailed: quark.installation, error })}
          >
            <QuarkScope port={runtime.ui.port} quark={quark} className="matter-quark-controller">
              <Controller client={clientOf(quark.installation)} />
            </QuarkScope>
          </ContributionBoundary>
        ) : null;
      })}
    </>
  );
}
