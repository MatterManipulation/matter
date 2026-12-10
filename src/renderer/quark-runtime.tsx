import { Button } from "@matter/ui";
import { QuarkScopeContext, QuarkWindowContext, type WindowLocation } from "@matter/ui/host";
import {
  Component,
  type ContextType,
  createContext,
  type ErrorInfo,
  type MouseEvent,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { schemaShape } from "../sdk/build/schema-shape.ts";
import type {
  QuarkClient,
  QuarkDescriptor,
  QuarkManifest,
  QuarkRun,
  QuarkUi,
  QuarkUiModule,
} from "../sdk/contracts.ts";
import type { DesktopBridge } from "../sdk/desktop.ts";
import { WIRE_TEXT_MAX } from "../sdk/errors.ts";
import { quarkLacks } from "../sdk/live-frame.ts";
import { scopeMark } from "../sdk/quark-scope.ts";
import { type QuarkWait, standingWords } from "../sdk/quark-standing.ts";
import { QUARK_UI, type QuarkUiMark } from "../sdk/views.ts";
import { holdFocus } from "../ui/focus-back.ts";
import { WaitingLine } from "../ui/waiting.tsx";
import { type Asked, askUntilArrived } from "./ask-again.ts";
import { canAskToFix } from "./QuarkProblem.tsx";
import { importing } from "./quark-import.ts";
import { styling } from "./quark-style.ts";
import { backendlessPort, type RunPort, windowPort } from "./window-port.ts";

export interface LoadedUi {
  url: string;
  module: QuarkUiModule;
  /** How its windows reach the run they are bound to: one per run, and per
   * Reload, so nothing of one binding stays current in the next. */
  port?: RunPort;
}
/** A quark's UI in the window. Loading while its renderer and styles load or
 * its binding comes up, `reloading` when that is Reload binding it again.
 * Ready means both loaded and its binding is up for `run`, the quark's run
 * it was bound in, though its binding may have lost its state since (`lost`),
 * and a window's view may have failed to render, which takes down that window
 * alone: `failedViews` says why, by window ID. An error (its UI didn't load, or its Controller
 * failed) takes it all down, and keeps what loaded, if anything did; `again`
 * asks for a UI whose request was dropped. The
 * loader reports all but the failures, which `useQuarkRuntimes` keeps apart
 * and lays over its reports, so neither clears the other. */
export type Runtime =
  | { phase: "loading"; ui?: LoadedUi; reloading?: true }
  | {
      phase: "ready";
      ui: LoadedUi;
      run: QuarkRun;
      failedViews?: Readonly<Record<string, ViewFailure>>;
      lost?: Lost;
    }
  | { phase: "unavailable"; ui: LoadedUi }
  | { phase: "error"; error: string; ui?: LoadedUi; again?: () => void };
/** A window's view that failed to render: why, and at which of its quark's
 * places. `repeats` when drawing it again fails the same way: it read a
 * state its quark doesn't have, or a setting it doesn't list (`quarkLacks`). */
export type ViewFailure = { error: string; at: WindowLocation | null; repeats: boolean };
export const viewFailure = (error: Error, at: WindowLocation | null): ViewFailure => ({
  error: error.message,
  at,
  repeats: quarkLacks(error),
});
/** A binding whose state stopped arriving while the quark runs: why, for the
 * quark's log, and how to bind it again, which every window of it shares. */
type Lost = { cause: string; reconnect: () => void };

/** The quark's UI once bound in the run the quark is in; until then a new
 * run is still starting for its windows. */
const boundForRun = (quark: Pick<QuarkDescriptor, "run">, runtime: Runtime | undefined) =>
  runtime?.phase === "ready" && runtime.run === quark.run ? runtime : undefined;

/** Whether the quark's UI reaches it now: its UI is ready, bound in the run
 * the quark is in, and its binding hasn't lost its state. A value its binding
 * holds is that run's only then, since each attempt to bind clears what the
 * one before held. Matter draws a quark's UI only then, its windows,
 * settings pages, Controller, cards and gluons, so each mounts afresh after a
 * restart. */
export const runs = (
  quark: Pick<QuarkDescriptor, "status" | "run">,
  runtime: Runtime | undefined,
) => {
  const bound = boundForRun(quark, runtime);
  return quark.status === "ready" && bound !== undefined && !bound.lost;
};

export type LoadQuark = (url: string) => Promise<QuarkUiModule>;
export const defaultLoadQuark: LoadQuark = (url) =>
  import(/* @vite-ignore */ url) as Promise<QuarkUiModule>;

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** Why a quark's UI as a whole failed, its renderer or its Controller. */
export const uiLoadFailure = (runtime: Runtime | undefined): string | undefined =>
  runtime?.phase === "error" ? runtime.error : undefined;

/** Its binding's loss, while its state stopped arriving: what its Controller
 * and every window lose, with the Reload that binds it again. */
export const bindingLost = (runtime: Runtime | undefined) =>
  runtime?.phase === "ready" ? runtime.lost : undefined;

/** Whether Reload is binding it again now, until that settles. */
export const reloading = (runtime: Runtime | undefined) =>
  runtime?.phase === "loading" && runtime.reloading === true;

/** A manifest part as text whatever its keys' order, none as nothing: two
 * parts are the same views, with the same params, parents and gluon places,
 * when their texts are. */
const canonical = (value: unknown): string =>
  JSON.stringify(value ?? null, (_key, part: unknown) =>
    part && typeof part === "object" && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : part,
  );

/** A window's places as their contract: each param schema without its
 * annotations, a default among them, which a generated one (a new ID, say)
 * gives anew each time the views are read. */
const placesOf = (views: QuarkManifest["views"] | null) =>
  views &&
  Object.fromEntries(
    Object.entries(views).map(([name, view]) => [
      name,
      { ...view, params: schemaShape(view.params) },
    ]),
  );

/** Why a quark's UI can't be drawn, if it can't: it must come from
 * `defineUi`, with a component for each settings page and background its
 * manifest names and no other, places when it has a window, and the views
 * the build read from `ui/views.ts`. */
export function uiMismatch(
  ui: QuarkUi,
  manifest: Pick<
    QuarkManifest,
    "window" | "settingsPages" | "backgrounds" | "views" | "cards" | "gluons"
  >,
): string | undefined {
  const mark = (ui as Partial<Record<typeof QUARK_UI, QuarkUiMark>>)[QUARK_UI];
  if (!mark) return "ui/index.tsx must export default defineUi(…) from @matter/sdk/window";
  const names = (value: object | null | undefined) =>
    Object.keys(value ?? {})
      .sort()
      .join(", ");
  const differs = (part: string, given: object | null | undefined, named: readonly string[]) => {
    const expected = [...named].sort().join(", ");
    return names(given) === expected
      ? undefined
      : `defineUi's ${part} are ${names(given) || "none"}, and quark.json names ${expected || "none"}`;
  };
  return (
    differs(
      "settings pages",
      ui.settingsPages,
      (manifest.settingsPages ?? []).map(({ id }) => id),
    ) ??
    differs(
      "backgrounds",
      ui.backgrounds,
      (manifest.backgrounds ?? []).map(({ name }) => name),
    ) ??
    (manifest.window && !ui.View
      ? "quark.json opens a window, and defineUi draws no place for it: pass views from ui/views.ts and a component for each"
      : undefined) ??
    (!manifest.window && ui.View
      ? "defineUi's views have places, and quark.json opens no window"
      : undefined) ??
    (canonical(placesOf(mark.views)) !== canonical(placesOf(manifest.views)) ||
    canonical(mark.cards) !== canonical(manifest.cards) ||
    canonical(mark.gluons) !== canonical(manifest.gluons)
      ? "defineUi's views aren't the ones the build read: pass views from ui/views.ts"
      : undefined)
  );
}

/** Writes a line to a quark's log, by its installation, on its computer:
 * Matter's window gives it. */
export const QuarkLogContext = createContext<(installation: string, line: string) => void>(
  () => {},
);

/** Where a quark's UI draws as one part: what it throws shows as that part
 * failing in its place, or `fallback` where that shows elsewhere, and goes to
 * the quark's log, where agents read it. `onError` hears it, to take down
 * more; `onAskToFix` hands it to Matter's agent; with `retry`, Try again
 * draws it afresh. */
export class ContributionBoundary extends Component<
  {
    children: ReactNode;
    /** The quark's installation, whose log hears what it threw. */
    quark: string;
    title: string;
    fallback?: ReactNode;
    onError?: ((error: Error) => void) | undefined;
    onAskToFix?: (() => void) | undefined;
    retry?: boolean;
  },
  { error?: Error }
> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: unknown) {
    // Whatever was thrown, `null` or `""` included, fails the part.
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }
  static override contextType = QuarkLogContext;
  declare context: ContextType<typeof QuarkLogContext>;
  override componentDidCatch(error: unknown, _info: ErrorInfo) {
    // A quark can throw anything, not only an Error.
    const thrown = error instanceof Error ? (error.stack ?? error.message) : String(error);
    this.context(
      this.props.quark,
      `${this.props.title} couldn't render: ${thrown}`.slice(0, WIRE_TEXT_MAX),
    );
    this.props.onError?.(error instanceof Error ? error : new Error(String(error)));
  }
  override render() {
    if (this.state.error && this.props.fallback !== undefined) return this.props.fallback;
    if (this.state.error)
      return (
        <div className="matter-unavailable">
          <div>
            <strong>{this.props.title} stopped working</strong>
            {(this.props.retry || this.props.onAskToFix) && (
              <div className="matter-unavailable-actions">
                {this.props.retry && (
                  <Button size="xs" onClick={() => this.setState({ error: undefined })}>
                    Try again
                  </Button>
                )}
                {this.props.onAskToFix && (
                  <Button size="sm" onClick={this.props.onAskToFix}>
                    Ask Matter to fix it
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      );
    return this.props.children;
  }
}

const NO_CHANGES: RunPort["changes"] = { subscribe: () => () => {}, count: () => 0 };

/** Where a quark's UI draws: marked as the quark's, as its CSS is scoped at
 * build, so its styles reach what it draws, a dialog it opens included, and
 * nothing else. Every quark component Matter mounts is inside one, a pane of
 * its run: while one is mounted, the run's port keeps the states its windows
 * read (`windowPort`). */
export function QuarkScope({
  quark,
  className,
  port,
  wait = null,
  children,
}: {
  quark: Pick<QuarkDescriptor, "installation"> & {
    manifest: Pick<QuarkDescriptor["manifest"], "id" | "title" | "forks">;
  };
  className: string;
  port?: RunPort | undefined;
  /** What its place shows while its view waits on its first state: nothing,
   * unless given. */
  wait?: ReactNode;
  children: ReactNode;
}) {
  // Counted above the boundary, so a pane whose view still waits on its
  // first state counts, and in the commit itself, so that state can't arrive
  // between the render that asked for it and the count.
  useLayoutEffect(() => port?.pane(), [port]);
  // A state's first value redraws the pane from here: React holds a
  // suspended view's own retry back until 300 ms after its fallback drew
  // (`FALLBACK_THROTTLE_MS`), and never an update of the component that
  // draws the boundary.
  const { subscribe, count } = port?.changes ?? NO_CHANGES;
  useSyncExternalStore(subscribe, count);
  const { installation } = quark;
  const { id } = quark.manifest;
  const { forks } = quark.manifest;
  const scope = useMemo(
    () => ({ id, installation, ...(forks ? { forks } : {}) }),
    [id, installation, forks],
  );
  return (
    <QuarkWindowContext.Provider value={port ?? null}>
      <QuarkScopeContext.Provider value={scope}>
        <div className={className} {...scopeMark(id)}>
          {/* A state's first value suspends what reads it (`useLive`): the
              wait is the quark's alone, so Matter's page goes on drawing.
              This is the one boundary of Matter's around the view: a
              change redraws this component, which has React try the view
              again, where it would skip a boundary drawn further in. */}
          <Suspense fallback={wait}>{children}</Suspense>
        </div>
      </QuarkScopeContext.Provider>
    </QuarkWindowContext.Provider>
  );
}

/** What a quark with no renderer draws: nothing. It is bound all the same
 * where Matter's own page reads its run: its declared settings rows. */
const NO_UI: QuarkUiModule = {
  default: Object.defineProperty({}, QUARK_UI, {
    value: { views: null, cards: null, gluons: null } satisfies QuarkUiMark,
  }) as QuarkUi,
};

/** What a loader's report says in its quark's log: a UI that fails to load
 * or bind says so there, as a render failure does from its boundary. */
const logged = (runtime: Runtime) =>
  runtime.phase === "error"
    ? `Its UI failed: ${runtime.error}`
    : runtime.phase === "ready" && runtime.lost
      ? `Its windows stopped receiving its state: ${runtime.lost.cause}`
      : undefined;

/**
 * Loads a quark's renderer with its styles, whichever didn't arrive asked for
 * again in one round (`askUntilArrived`), its UI there once all have, and
 * keeps its binding up while the quark runs. Loading and binding each have
 * one effect: the first holds the module for as long as this renderer is the quark's, the second is the
 * one place the binding follows the quark's availability, and only its
 * latest change reports, by the quark's installation. A quark with no
 * renderer is bound on `NO_UI`, so its run has one port too. `bridge` is
 * the quark's computer's: its binding, and its log, are there.
 */
export function QuarkLoader({
  descriptor,
  bridge,
  loadQuark,
  sharedUi,
  onRuntime,
}: {
  descriptor: QuarkDescriptor;
  bridge: Pick<DesktopBridge, "call" | "watch" | "unwatch" | "subscribeServices" | "quarkLogs">;
  loadQuark: LoadQuark;
  /** An already-loaded module from an earlier computer running the same source
   * (`sameSource`), whose stylesheets are already in `document.head` under the
   * same quark ID scope. Reused directly so remote peers bind without fetching
   * or parsing a second copy. */
  sharedUi?: QuarkUiModule | undefined;
  onRuntime: (installation: string, runtime: Runtime | null) => void;
}) {
  const id = descriptor.manifest.id;
  const { installation } = descriptor;
  // The bridge its computer is reached over now: a new one as that computer
  // comes back, which its loading and its binding outlive.
  const bridgeNow = useRef(bridge);
  bridgeNow.current = bridge;
  const said = useCallback(
    (runtime: Runtime | null) => {
      const line = runtime && logged(runtime);
      // A log line that can't be written has nowhere else to be said.
      if (line) void bridgeNow.current.quarkLogs.write(id, line).catch(() => {});
      onRuntime(installation, runtime);
    },
    [id, installation, onRuntime],
  );
  // Each run binds anew, though its stop and start may reach the window as
  // one update; a quark that isn't ready has none to bind to.
  const run = descriptor.status === "ready" ? descriptor.run : undefined;
  const stylesKey = (descriptor.styleUrls ?? []).join("\n");
  // What the UI must draw, as values, so a new descriptor of the same build
  // loads nothing again.
  const { window, settingsPages, backgrounds, views, cards, gluons } = descriptor.manifest;
  const partsKey = JSON.stringify({ window, settingsPages, backgrounds, views, cards, gluons });
  const [ui, setUi] = useState<LoadedUi | null>(null);
  // The loaded UI whose binding is live; a disposed one reports nothing more.
  const live = useRef<LoadedUi | null>(null);
  /** Its renderer and its styles, as they are asked for. */
  const asked = useRef<Asked | null>(null);
  /** The run's port while it is bound, and the bridge it reaches now. */
  const bound = useRef<{ port: RunPort; bridge: typeof bridge } | null>(null);
  const urlKey = descriptor.rendererUrl ?? "";
  /** A borrowed `sameSource` module, latched for `urlKey` so changes on the
   * lending computer never blank or remount this computer's open windows.
   * Ignored once this loader has already loaded its own module for `urlKey`. */
  const [latched, setLatched] = useState<{ url: string; module: QuarkUiModule } | null>(() =>
    sharedUi ? { url: urlKey, module: sharedUi } : null,
  );
  if (sharedUi !== undefined && ui?.url !== urlKey && latched?.url !== urlKey) {
    setLatched({ url: urlKey, module: sharedUi });
  }
  const borrowed = latched?.url === urlKey ? latched.module : undefined;

  useEffect(() => {
    const url = descriptor.rendererUrl;
    if (borrowed !== undefined) {
      try {
        if (!borrowed.default || typeof borrowed.default !== "object")
          throw new Error("Renderer module has no valid default QuarkUi export");
        const mismatch = uiMismatch(borrowed.default, JSON.parse(partsKey));
        if (mismatch) throw new Error(mismatch);
        const loaded: LoadedUi = { url: url ?? "", module: borrowed };
        live.current = loaded;
        setUi(loaded);
      } catch (cause) {
        said({ phase: "error", error: messageOf(cause) });
      }
      return () => {
        live.current = null;
        setUi(null);
        said(null);
      };
    }
    let cancelled = false;
    said({ phase: "loading" });
    const styles = stylesKey
      .split("\n")
      .filter(Boolean)
      .filter(
        (href) =>
          !document.head.querySelector(`link[data-matter-quark-style="${CSS.escape(href)}"]`),
      )
      .map((href) => styling(href, () => whole()));
    const load = url === undefined ? undefined : importing(url, loadQuark);
    let module: QuarkUiModule | undefined;
    /** Why its code hasn't arrived. */
    let missing = "";
    /** Its code failed by itself: told at once, and nothing more is asked for. */
    let failed = false;
    let settle = () => {};
    const settled = new Promise<void>((done) => {
      settle = done;
    });
    /** Draws it once its code and its styles are all there. */
    const whole = () => {
      if (cancelled || failed || !module || !styles.every((style) => style.arrived())) return;
      const loaded: LoadedUi = { url: url ?? "", module };
      live.current = loaded;
      setUi(loaded);
      settle();
    };
    const code = async () => {
      if (module) return;
      missing = "Its code didn't answer";
      const came = load ? await load() : ({ kind: "loaded", module: NO_UI } as const);
      if (came.kind === "dropped") missing = messageOf(came.cause);
      // Of two asks that both arrive, the first is the one drawn.
      if (came.kind === "dropped" || cancelled || failed || module) return;
      try {
        if (came.kind !== "loaded") throw came.cause;
        if (!came.module.default || typeof came.module.default !== "object")
          throw new Error("Renderer module has no valid default QuarkUi export");
        const mismatch = uiMismatch(came.module.default, JSON.parse(partsKey));
        if (mismatch) throw new Error(mismatch);
        module = came.module;
        whole();
      } catch (cause) {
        failed = true;
        said({ phase: "error", error: messageOf(cause) });
        settle();
      }
    };
    const round = askUntilArrived({
      ask: () => Promise.all([code(), ...styles.map((style) => style.ask())]),
      settled,
      began: () => said({ phase: "loading" }),
      ended: () =>
        said({
          phase: "error",
          error: module
            ? `Its styles didn't arrive: ${styles.flatMap((style) => (style.arrived() ? [] : [style.href])).join(", ")}`
            : missing,
          again: () => round.now(),
        }),
    });
    asked.current = round;
    return () => {
      cancelled = true;
      round.stop();
      asked.current = null;
      live.current = null;
      setUi(null);
      for (const style of styles) style.remove();
      said(null);
    };
  }, [descriptor.rendererUrl, borrowed, said, loadQuark, stylesKey, partsKey]);

  // If a lending peer goes away while we keep its already-loaded JS module,
  // attach this computer's own stylesheets in the background so open windows
  // keep their styling without blanking or remounting.
  const needsFallbackStyles =
    borrowed !== undefined && sharedUi === undefined && stylesKey.length > 0;
  useEffect(() => {
    if (!needsFallbackStyles) return;
    let settle = () => {};
    const settled = new Promise<void>((done) => {
      settle = done;
    });
    const styles = stylesKey
      .split("\n")
      .filter(Boolean)
      .filter(
        (href) =>
          !document.head.querySelector(`link[data-matter-quark-style="${CSS.escape(href)}"]`),
      )
      .map((href) =>
        styling(href, () => {
          if (styles.every((style) => style.arrived())) settle();
        }),
      );
    if (styles.length === 0) return;
    const round = askUntilArrived({
      ask: () => Promise.all(styles.map((style) => style.ask())),
      settled,
      began: () => {},
      ended: () => {},
    });
    asked.current = round;
    return () => {
      round.stop();
      if (asked.current === round) asked.current = null;
      for (const style of styles) style.remove();
    };
  }, [needsFallbackStyles, stylesKey]);

  useEffect(() => {
    if (!ui) return;
    const report = (runtime: Runtime) => {
      if (live.current === ui) said(runtime);
    };
    if (run === undefined) {
      report({ phase: "unavailable", ui });
      return;
    }
    // Nothing of a quark with no backend runs: its UI draws on a port with
    // nothing to call or follow.
    if (run === "none") {
      report({ phase: "ready", ui: { ...ui, port: backendlessPort(id) }, run });
      return;
    }
    // One port for this run, and a new one for each Reload: a binding is
    // ready at once, each window's state arriving as it reads it, and lost
    // once any of its states stops arriving, which offers the Reload. Its
    // computer coming back after it was away doesn't end it: the port takes
    // the new bridge (below), and nothing of its windows is drawn anew.
    let port: ReturnType<typeof windowPort> | undefined;
    const bind = () => {
      port?.dispose();
      let cause: string | undefined;
      const over = bridgeNow.current;
      const mine = windowPort(over, id, run, (why) => {
        if (port !== mine || cause !== undefined) return;
        cause = why;
        report({
          phase: "ready",
          ui: { ...ui, port: mine },
          run,
          lost: { cause, reconnect: bind },
        });
      });
      port = mine;
      bound.current = { port: mine, bridge: over };
      report({ phase: "ready", ui: { ...ui, port: mine }, run });
    };
    bind();
    return () => {
      port?.dispose();
      port = undefined;
      bound.current = null;
    };
  }, [ui, id, said, run]);
  // The same run over its computer's new connection: the port it is bound
  // on follows its states there, and what was dropped is asked for there.
  useEffect(() => {
    asked.current?.soon();
    const now = bound.current;
    if (!now || now.bridge === bridge) return;
    bound.current = { ...now, bridge };
    now.port.rebind(bridge);
  }, [bridge]);
  return null;
}

/** Where a quark's UI draws: one window's view, a settings page, or a view
 * outside its window (a call's card, a held gluon). */
export type Surface = { mode: "view"; window: string } | { mode: "settings" } | { mode: "slot" };

/** What a quark's window, settings page, card or gluon shows: one wait,
 * saying which, from the quark stopping on its way to starting again until
 * its UI is bound to its new run, a new build of it included, or while Matter
 * builds it again or Reload binds it again; why it can't show the quark when
 * its UI didn't load, its build again failed, its binding lost its state, the
 * quark can't run now (it failed, its UI failed, or it isn't running) or a
 * window's own view failed to render; else the quark, with what draws it.
 * Agents read the same reason in matter_windows. */
type Showing =
  | { kind: "loading"; wait: QuarkWait }
  /** `broken` when an error keeps it from running, which Matter's agent may
   * fix; `detail`, what the window's code threw or why its binding was lost,
   * is for agents alone; `reload` when Reload window may be all it needs: the
   * view drawn again, or the quark bound again; `tryAgain` asks for a UI
   * whose request was dropped. */
  | {
      kind: "unavailable";
      heading: string;
      reason?: string;
      broken: boolean;
      detail?: string;
      reload?: "view" | (() => void);
      tryAgain?: () => void;
    }
  /** `run`: the quark's run its UI is bound to, which what it draws calls. */
  | { kind: "ready"; ui: LoadedUi; run: QuarkRun };
const STATUS_WORDS: Record<QuarkDescriptor["status"], string> = {
  starting: "It is starting.",
  ready: "It is starting.",
  stopping: "It is stopping.",
  unavailable: "It can't run.",
  failed: "It stopped.",
  disabled: "It is turned off. Turn it on in Settings.",
};

export function showing(
  descriptor: QuarkDescriptor,
  runtime: Runtime | undefined,
  surface: Surface,
): Showing {
  const { title } = descriptor.manifest;
  // Another Matter's kit built its package: this one builds it again and loads
  // its UI only then, so a window waits for that, whatever the old UI did.
  if (descriptor.rebuild)
    return descriptor.rebuild.failed
      ? {
          kind: "unavailable",
          heading: standingWords.notReady(title),
          reason: descriptor.error ?? descriptor.rebuild.failed.message,
          broken: true,
        }
      : { kind: "loading", wait: "building" };
  // An open window or settings page sees its quark stop only on its way to
  // starting again, as turning a quark off takes both away: it waits as for
  // the start, in one wait until its UI is bound to the new run.
  const starting = descriptor.status === "starting" || descriptor.status === "stopping";
  const wait = { kind: "loading", wait: reloading(runtime) ? "reloading" : "starting" } as const;
  // What its code threw is for agents; the person reads that it failed.
  const part = { view: "window", settings: "settings page", slot: "view" }[surface.mode];
  const thrown = runtime?.phase === "error" ? runtime.error : undefined;
  const error = thrown === undefined ? descriptor.error : `Its ${part} stopped working.`;
  const detail = thrown === undefined ? {} : { detail: thrown };
  const broken = error !== undefined || descriptor.status === "failed";
  const cantRun = {
    kind: "unavailable",
    heading: standingWords.unavailable(title),
    reason: error ?? STATUS_WORDS[descriptor.status],
    broken,
    ...detail,
  } as const;
  // While its UI loads, or a UI loaded from the build before is never drawn
  // as this one's: it waits, unless the quark can't run anyway.
  const down = !starting && descriptor.status !== "ready";
  if (!runtime || runtime.phase === "loading") return down ? cantRun : wait;
  if (runtime.ui && runtime.ui.url !== descriptor.rendererUrl) return down ? cantRun : wait;
  if (!runtime.ui)
    return {
      kind: "unavailable",
      heading: `${title} couldn't load`,
      // A cause of its own goes under the heading; a generic one would only repeat it.
      ...(thrown === undefined && error ? { reason: error } : {}),
      broken,
      ...detail,
      ...(runtime.phase === "error" && runtime.again ? { tryAgain: runtime.again } : {}),
    };
  // Matter draws a window or settings page only while its quark runs, bound to
  // the run it is in, so each mounts afresh once it is: it shows the wait
  // while the quark starts, and why not while it can't run.
  const bound = boundForRun(descriptor, runtime);
  if (!error && (starting || (descriptor.status === "ready" && !bound))) return wait;
  // A binding that lost its state: Reload binds again.
  if (descriptor.status === "ready" && bound?.lost)
    return {
      kind: "unavailable",
      heading: `${title} stopped updating`,
      broken: false,
      detail: bound.lost.cause,
      reload: bound.lost.reconnect,
    };
  if (!bound || !runs(descriptor, bound)) return cantRun;
  const failed = surface.mode === "view" ? bound.failedViews?.[surface.window] : undefined;
  if (failed)
    return {
      kind: "unavailable",
      heading: `${title}'s window stopped working`,
      broken: true,
      ...(failed.repeats ? {} : { reload: "view" as const }),
      detail: failed.error,
    };
  return { kind: "ready", ui: runtime.ui, run: bound.run };
}

/** What keeps a quark's UI from showing, or one of its windows' views: the first failure. */
export const uiFailure = (runtime: Runtime | undefined): string | undefined =>
  runtime?.phase === "error"
    ? runtime.error
    : runtime?.phase === "ready"
      ? Object.values(runtime.failedViews ?? {})[0]?.error
      : undefined;

type ContributionProps = {
  descriptor: QuarkDescriptor;
  runtime: Runtime | undefined;
  client: QuarkClient;
  /** Asks Matter's agent to fix the quark, with why it can't run. */
  onAskToFix?: (problem: string) => void;
  /** Starts the quark again, by its ID, when its process failed. */
  onStartAgain?: (quarkId: string) => void;
  /** Opens its marketplace's update for review, by its ID: given while it has one. */
  onUpdate?: (quarkId: string) => void;
} & (
  | {
      mode: "view";
      window: string;
      /** Hears the view's render error, which takes down this window alone. */
      onRenderError: (error: Error) => void;
      /** Draws the window again after its view failed. */
      onReload: () => void;
      /** Told each time its view is drawn, what it reads being there. */
      onShown: () => void;
      /** In place of its waits, while its computer is away and none can end. */
      away: ReactNode;
    }
  /** A settings page, by its ID: its render error shows on that page and goes
   * no further. Told each time its view is drawn, in place of its wait. */
  | { mode: "settings"; page: string; onShown: () => void }
);

export function QuarkContribution(props: ContributionProps) {
  const { descriptor, runtime, client, onAskToFix, onStartAgain, onUpdate } = props;
  const shown = showing(descriptor, runtime, props);
  const away = props.mode === "view" && props.away;
  if (shown.kind === "loading" && away) return away;
  if (shown.kind === "loading")
    return <WaitingLine>{standingWords.wait(shown.wait, descriptor.manifest.title)}</WaitingLine>;
  if (shown.kind === "unavailable") {
    const again = onStartAgain && startsAgain(descriptor) ? onStartAgain : undefined;
    const ask =
      onAskToFix &&
      shown.broken &&
      (!descriptor.rebuild?.failed || canAskToFix(descriptor.rebuild.failed, descriptor.source))
        ? onAskToFix
        : undefined;
    const update = onUpdate && shown.broken ? onUpdate : undefined;
    const reload =
      shown.reload === "view" ? (props.mode === "view" ? props.onReload : undefined) : shown.reload;
    // Its button goes with what it brings: the window or page around it, which
    // stays, holds the focus, and Tab goes on into the view that comes.
    const holding = (act: () => void) => (event: MouseEvent<HTMLButtonElement>) => {
      holdFocus(event.currentTarget.closest(".matter-unavailable")?.parentElement);
      act();
    };
    return (
      <div className="matter-unavailable">
        <div>
          <strong>{shown.heading}</strong>
          {shown.reason && <small>{shown.reason}</small>}
          {(again || ask || update || reload || shown.tryAgain) && (
            <div className="matter-unavailable-actions">
              {reload && (
                <Button size="sm" onClick={holding(reload)}>
                  Reload window
                </Button>
              )}
              {update && (
                <Button size="sm" variant="primary" onClick={() => update(descriptor.manifest.id)}>
                  Update
                </Button>
              )}
              {again && (
                <Button size="sm" onClick={holding(() => again(descriptor.manifest.id))}>
                  Start again
                </Button>
              )}
              {shown.tryAgain && (
                <Button size="sm" onClick={holding(shown.tryAgain)}>
                  Try again
                </Button>
              )}
              {ask && (
                <Button
                  size="sm"
                  onClick={() =>
                    ask(shown.reason ? `${shown.heading}: ${shown.reason}` : shown.heading)
                  }
                >
                  Ask Matter to fix it
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }
  const { module, port } = shown.ui;
  const view = props.mode === "view";
  const View = view
    ? (module.default.View ?? NoWindow)
    : (module.default.settingsPages?.[props.page] ?? NoSettings);
  return (
    <ContributionBoundary
      quark={descriptor.installation}
      title={descriptor.manifest.title}
      onError={view ? props.onRenderError : undefined}
      onAskToFix={
        onAskToFix &&
        (() =>
          onAskToFix(
            `${descriptor.manifest.title}'s ${view ? "window" : "settings page"} doesn't work`,
          ))
      }
    >
      <QuarkScope
        quark={descriptor}
        port={port}
        className={view ? "matter-quark-contribution" : "matter-settings-contribution"}
        wait={away || <LateWait title={descriptor.manifest.title} />}
      >
        <View client={client} />
        <Shown told={props.onShown} />
      </QuarkScope>
    </ContributionBoundary>
  );
}

/** Beside a window's or a settings page's view, inside its wait: drawn, and
 * so told, with it alone. */
function Shown({ told }: { told(): void }) {
  useLayoutEffect(told, [told]);
  return null;
}

/** What a window or a settings page shows while its view waits on its first
 * state, which arrives in a frame or two: by the timing rule nothing at
 * first, then the wait a quark that is starting shows, since to the person
 * it still is. A card, a gluon, a backdrop and the Controller leave their
 * place empty meanwhile. */
function LateWait({ title }: { title: string }) {
  return <WaitingLine>{standingWords.wait("starting", title)}</WaitingLine>;
}

/** Matter opens a window only for a quark whose manifest has one, and its
 * build holds defineUi to drawing it; should one open, its boundary says so. */
function NoWindow(): never {
  throw new Error("Its UI draws no window");
}
/** Matter shows only the settings pages a manifest declares, and the build
 * holds defineUi to a component for each; should one show, its boundary says so. */
function NoSettings(): never {
  throw new Error("Its UI draws no such settings page");
}

/** A quark whose process failed can start again, and so can one Matter
 * couldn't build again, which may have been for a moment, with npm offline,
 * unless its source is a Git commit written for an older kit
 * (QUARK_NEEDS_UPDATE): those files never change, so the same build fails
 * the same way, and its update is the way. One that can't run as built
 * (unavailable, or being built again) would fail the same way: its update or
 * its fix is the way. */
export const startsAgain = (quark: QuarkDescriptor) =>
  quark.status === "failed" ||
  (quark.rebuild?.failed !== undefined && !(needsUpdate(quark) && quark.source.kind === "git"));

/** Matter couldn't build it again for this Matter because its source is
 * written for an older kit: it needs an update, its marketplace's or, for a
 * folder's, the changes since its kit. */
export const needsUpdate = (quark: QuarkDescriptor) =>
  quark.rebuild?.failed?.code === "QUARK_NEEDS_UPDATE";

/** A quark with a UI has a renderer to load: its settings pages, its Controller,
 * its backgrounds and, if it has a window, what the window shows. */
export const hasUi = (quark: QuarkDescriptor): quark is QuarkDescriptor & { rendererUrl: string } =>
  quark.rendererUrl !== undefined;

/** A quark with a window has a UI that draws one and a place in the nucleus's menu. */
export const hasWindow = (
  quark: QuarkDescriptor,
): quark is QuarkDescriptor & { rendererUrl: string } =>
  hasUi(quark) && quark.manifest.window !== undefined;

/** What a person reads when a quark's UI fails, `name` being what they call
 * the quark there: what of it they see fail, its window, else its settings
 * page, else what it runs in the background (its Controller, which nothing
 * else of it shows). */
export function uiFailureWords(
  quark: QuarkDescriptor,
  name: string,
): { summary: string; line: string } {
  if (quark.manifest.window)
    return { summary: "Its window didn't load", line: `${name}'s window doesn't work` };
  if (quark.manifest.settingsPages?.length)
    return {
      summary: "Its settings page didn't load",
      line: `${name}'s settings page doesn't work`,
    };
  return {
    summary: "Its work in the background stopped",
    line: `${name}'s work in the background stopped`,
  };
}
