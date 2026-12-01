// A quark's window across the computers that run it: what each computer's
// run of the quark holds (`useEverywhere`), a scope in which every hook of
// the kit works on one of them (`On`), a list drawn one block per computer
// (`OnEach`), the computer a part is drawn for and
// whether the person is at it (`useComputer`, `useHere`), and navigating and
// opening that follow the scope (`useNavigate`, `useOpen`).
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { ListState, ProblemNotice } from "@matter/ui";
import {
  ComputerGlyph,
  PlacesContext,
  type QuarkPeer,
  QuarkPeersContext,
  QuarkRunsContext,
  QuarkScopeContext,
  QuarkWindowContext,
} from "@matter/ui/host";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  createContext,
  createElement,
  Fragment,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import { type MatterFailure, matterFailure } from "../coded-error.ts";
import type { ComputerIcon } from "../computer-icons.ts";
import type { ReadonlyValue } from "../readonly-value.ts";
import type { StateRef } from "../service.ts";
import type { Navigate, Open, ViewDefinitions } from "../views.ts";
import { atomOf, problemOf, registryOf } from "./atoms.ts";

/** One computer's run of the quark, for this load of the page (a key,
 * comparable, worth nothing once stored), as `useEverywhere` gives it. */
export type On = string & { readonly __on: unique symbol };

/** What a computer's run holds of a state: its value, not read yet, or why
 * it couldn't be read. */
export type EverywhereRead<A> =
  | { readonly state: "ready"; readonly value: ReadonlyValue<A> }
  | { readonly state: "reading" }
  | { readonly state: "failed"; readonly problem: MatterFailure };

/** One computer's share of a state read everywhere. */
export interface Everywhere<A> {
  readonly on: On;
  /** Its computer's name, as the person knows it. */
  readonly name: string;
  /** Its computer's icon: the person's pick, else its system's (`ComputerMark` draws it). */
  readonly icon: ComputerIcon;
  /** It is the window's own computer's: what the window's place names (its
   * thread, its open row) is among these. None is while the window's own
   * run has no entry (not bound yet, or its state lost). */
  readonly own: boolean;
  /** Its computer away, what it last read: `useUnreached` names it then, and
   * `useComputer().reached` under its `On` is false. */
  readonly read: EverywhereRead<A>;
}

/** A scope's `on` that names no run the window reaches now: one kept from
 * before, or a computer that went. */
export class NotReached extends matterFailure<NotReached>()("NOT_REACHED", {
  message: "That computer's run of this quark isn't reached now.",
}) {}

/** The window's own run outside Matter, as a quark's tests draw it. */
const HERE = "here" as On;

/** The run a part of the window is drawn for, under `<On>`. */
const OnContext = createContext<QuarkPeer | null>(null);

const readOf = <A,>(result: AsyncResult.AsyncResult<A, MatterFailure>): EverywhereRead<A> => {
  if (AsyncResult.isSuccess(result))
    return { state: "ready", value: result.value as ReadonlyValue<A> };
  if (AsyncResult.isFailure(result))
    return { state: "failed", problem: problemOf(result.cause) ?? new NotReached() };
  return { state: "reading" };
};

/**
 * `ref` on each run of `peers`, through the registry its hooks use there, so
 * a row drawn under `<On>` for one reads the same value and the port follows
 * it once: `get` answers the same array until a run's read changed, and
 * `subscribe` follows each run until the answer is called.
 */
export function everywhereOf<A>(
  peers: readonly (Pick<QuarkPeer, "on" | "name" | "icon" | "port"> & {
    readonly own: boolean;
  })[],
  ref: StateRef<A>,
): { get(): readonly Everywhere<A>[]; subscribe(changed: () => void): () => void } {
  const atom = atomOf(ref);
  const each = peers.map((peer) => ({ peer, registry: registryOf(peer.port) }));
  let results: readonly unknown[] = [];
  let last: readonly Everywhere<A>[] = [];
  return {
    get() {
      const now = each.map(({ registry }) => registry.get(atom));
      if (now.length === results.length && now.every((result, at) => result === results[at]))
        return last;
      results = now;
      last = each.map(({ peer }, at) => ({
        on: peer.on as On,
        name: peer.name,
        icon: peer.icon,
        own: peer.own,
        read: readOf(now[at] as AsyncResult.AsyncResult<A, MatterFailure>),
      }));
      return last;
    },
    subscribe(changed) {
      const stops = each.map(({ registry }: { registry: AtomRegistry.AtomRegistry }) =>
        registry.subscribe(atom, changed),
      );
      return () => {
        for (const stop of stops) stop();
      };
    },
  };
}

/**
 * The state `ref` names from every computer the page has reached that runs
 * this quark at the window's source, in the page's order of computers (the
 * same in every window, so turning the window to another computer moves no
 * entry), each with its `on`, its computer's name, whether it is the window's
 * own (`own`, by the window's owner, never by its place in the list), and
 * whether it is read. A computer that goes away keeps its entry at its last
 * read; one removed, turned off here, cleared from this device while away, or
 * answering with another Matter or as another computer keeps none. While a view reads it, Matter
 * holds each other computer's run as on screen too (its pane, and its lease
 * while the window shows), so its quark's work runs there: that is its cost.
 */
export function useEverywhere<A>(ref: StateRef<A>): readonly Everywhere<A>[] {
  const window = useContext(QuarkPeersContext);
  const peers = window?.all;
  useLayoutEffect(() => window?.reading(), [window]);
  const port = useContext(QuarkWindowContext);
  const owner = window?.owner.computer;
  const store = useMemo(
    () =>
      everywhereOf(
        peers?.map((peer) => ({ ...peer, own: peer.computer === owner })) ??
          (port
            ? [{ on: HERE, name: "", icon: port.computer?.icon ?? "desktop", port, own: true }]
            : []),
        ref,
      ),
    [peers, owner, port, ref],
  );
  useLayoutEffect(() => {
    // The others' runs: the window's own holds its own.
    const held = (peers ?? []).filter((peer) => peer.computer !== owner).map((peer) => peer.hold());
    return () => {
      for (const release of held) release();
    };
  }, [peers, owner]);
  return useSyncExternalStore(store.subscribe, store.get);
}

/** Matter's quiet line for a computer not reached now. */
const Away = ({ name }: { name: string | undefined }) => (
  <ListState tone="muted" role="status">
    {`Can't reach ${name ?? "its computer"} now.`}
  </ListState>
);

/** Each run's number for this copy of the kit: what `On` draws anew a new
 * run under, since nothing of what the run before answered is the new one's. */
const runs = new WeakMap<object, number>();
let started = 0;
const runOf = (port: object): number => {
  const known = runs.get(port);
  if (known !== undefined) return known;
  started += 1;
  runs.set(port, started);
  return started;
};

/**
 * Draws `children` on the computer `on` names: every hook of the kit inside
 * (a read, a read with an input, a call, a follow, `useNavigate`, `useOpen`,
 * `useComputer`, `useHere`) and the conversation's parts work there. A
 * function passed down from above an `On` acts on the window's computer: take
 * it from the hook inside. It waits on what it reads by itself, drawing
 * nothing meanwhile. Its computer away, it draws them on, over what was last
 * read there: a call from them fails as any to an away computer does. An `on`
 * the window has no entry for (its quark between runs or gone, its computer
 * one that keeps none) draws Matter's quiet line in its place, saying which
 * computer, and its children once it is reached again; a new run there draws
 * them anew.
 */
export function On({ on, children }: { on: On; children?: ReactNode }) {
  const peers = useContext(QuarkPeersContext);
  const page = useContext(QuarkRunsContext);
  const peer = peers?.all.find((each) => each.on === on);
  const scope = useContext(QuarkScopeContext);
  const scoped = useMemo(
    () => (scope && peer ? { ...scope, installation: peer.installation } : scope),
    [scope, peer],
  );
  // Outside Matter, as a quark's test draws a window: its own run alone.
  if (!peers) return createElement(Suspense, { fallback: null }, children);
  if (!peer) return <Away name={page?.nameOf(on)} />;
  // Matter's scope reads Matter's own atoms; what is drawn inside reads the run's.
  return peer.scope(
    createElement(
      OnContext.Provider,
      { value: peer },
      createElement(
        QuarkWindowContext.Provider,
        { value: peer.port },
        createElement(
          QuarkScopeContext.Provider,
          { value: scoped },
          createElement(
            RegistryContext.Provider,
            { value: registryOf(peer.port) },
            createElement(
              Suspense,
              { fallback: null },
              createElement(Fragment, { key: runOf(peer.port) }, children),
            ),
          ),
        ),
      ),
    ),
  );
}

/** One computer's share of a state read everywhere, once read: what
 * `OnEach` draws a block with. */
export interface EverywhereReady<A> {
  readonly on: On;
  /** Its computer's name, as the person knows it. */
  readonly name: string;
  /** Its computer's icon (`Everywhere`'s `icon`). */
  readonly icon: ComputerIcon;
  /** It is the window's own computer's (`Everywhere`'s `own`). */
  readonly own: boolean;
  /** Computers are named in this list: one other than the window's own is
   * listed, as `OnEach` names its blocks by. */
  readonly named: boolean;
  readonly value: ReadonlyValue<A>;
}

/**
 * `of` (what `useEverywhere` answered) drawn one block per computer, in its
 * order, each under `<On>`, so what a block reads and does is its
 * computer's. Each block is keyed by its `on`: a computer coming or going
 * never mounts another's again (a form being typed there, a call under way).
 * Wherever a computer other than the window's own is listed (a sole one too,
 * while the window's own is away), each block is under its computer's icon
 * and name, a heading of `level`; the window's own alone has nothing added to what
 * `children` draws. A
 * computer still reading shows Matter's waiting line, one that couldn't be
 * read why; a ready one, `children` with its value. Another computer that is
 * away has Matter's line for that under its name, over its last read; the
 * window's own has it over the window. A ready computer that
 * holds nothing is the children's to say. `beside` is what a ready
 * computer's block puts on its name line, in its scope too: at the line's
 * end, over the rule, taking no room and moving nothing as it comes and
 * goes (a drop target). Where no name is drawn, neither is it.
 */
export function OnEach<A>({
  of,
  level = 2,
  beside,
  children,
}: {
  of: readonly Everywhere<A>[];
  level?: 2 | 3 | 4 | 5 | 6;
  beside?: (computer: EverywhereReady<A>) => ReactNode;
  children: (computer: EverywhereReady<A>) => ReactNode;
}): ReactNode {
  const unreached = useUnreached();
  const named = of.some((each) => !each.own);
  const Heading = `h${level}` as const;
  return of.map(({ on, name, icon, own, read }, at) => {
    const ready =
      read.state === "ready" ? { on, name, icon, own, named, value: read.value } : undefined;
    const away = !own && unreached.some((each) => each.on === on);
    return (
      <Fragment key={on}>
        {/* Always this place, the name or nothing, so the block after it stays mounted. */}
        {named && (
          <div className="matter-computer-line" data-after={at > 0 ? "" : undefined}>
            <Heading className="matter-computer-name">
              <ComputerGlyph icon={icon} />
              {name}
            </Heading>
            {ready && beside && (
              <div className="matter-computer-beside">
                <On on={on}>{beside(ready)}</On>
              </div>
            )}
          </div>
        )}
        {away && <Away name={name} />}
        {ready ? (
          <On on={on}>{children(ready)}</On>
        ) : read.state === "failed" ? (
          <ProblemNotice problem={read.problem} />
        ) : (
          !away && (
            <ListState tone="loading" role="status">
              Loading…
            </ListState>
          )
        )}
      </Fragment>
    );
  });
}

/** A computer as a part drawn for it knows it. */
export interface Computer {
  /** Its installation of the quark, for the page's life (`Everywhere`'s `on`). */
  readonly on: On;
  /** Its name, as the person knows it. */
  readonly name: string;
  /** Its icon: the person's pick, else its system's (`ComputerMark` draws it). */
  readonly icon: ComputerIcon;
  /** Whether the person looking is at it: Matter's own window of it. */
  readonly here: boolean;
  /** Whether the page reaches its run of the quark now: false while its
   * computer is away or the quark there between runs, true again once it
   * is back. Absent where no page says (a test's port alone): test
   * `reached === false` for away. */
  readonly reached?: boolean;
}

/** The computer the scope's quark runs on, as its context says it: the
 * `On` around, else the window's own, a held thing's its own, a test's port.
 * Kit-internal: it follows nothing, for a hook that needs only its `on`. */
export function useSaid() {
  const scoped = useContext(OnContext);
  const owner = useContext(QuarkPeersContext)?.owner;
  const port = useContext(QuarkWindowContext);
  return scoped ?? owner ?? port?.computer;
}

const NEVER = () => () => {};
const UNSAID = () => undefined;

/** Whether the page reaches `on`'s run now, followed as it changes; none
 * where no page says. It reads the page's runs, never a quark's state. */
function useReached(on: string | undefined): boolean | undefined {
  const runs = useContext(QuarkRunsContext);
  const reached = useCallback(
    () => (runs && on !== undefined ? runs.runOf(on).kind === "reached" : undefined),
    [runs, on],
  );
  return useSyncExternalStore(runs ? runs.subscribe : NEVER, runs ? reached : UNSAID);
}

/**
 * The computer this part's quark runs on: the `On` around, else the
 * window's own. Matter says it for every window, card and gluon it draws
 * (`QuarkPeersContext`'s owner, a held thing's its own), and a test's port
 * where no peers are drawn (`testWindowPort`); where nothing says, there is
 * none. `reached` follows the page's runs (`QuarkRunsContext`), never a
 * quark's state, so it holds no other computer's run on screen, as
 * `useEverywhere` does.
 */
export function useComputer(): Computer | undefined {
  const said = useSaid();
  const on = said?.on as On | undefined;
  const name = said?.name;
  const icon = said?.icon;
  const here = said?.here;
  const reached = useReached(on);
  // Its fields alone, never the run's port or its routing, and the same
  // object while they stay, so a quark may keep it or depend on it.
  return useMemo(
    () =>
      on === undefined || name === undefined || icon === undefined || here === undefined
        ? undefined
        : { on, name, icon, here, ...(reached === undefined ? {} : { reached }) },
    [on, name, icon, here, reached],
  );
}

/** A computer that may hold the window's quark's things and isn't reached now. */
export interface Unreached {
  /** Its installation of the quark, for the page's life (`Everywhere`'s `on`). */
  readonly on: On;
  /** Its name, as the person knows it. */
  readonly name: string;
}

const NONE: readonly Unreached[] = [];

/**
 * Every computer that may hold the window's quark's things and isn't reached
 * now, in the roster's order: each Matter's line over the window names at
 * its source (its computer away, or the quark there not ready), the window's
 * own when it is the one away, and one on its way or away whose quarks, as
 * said in this run or as the device kept them, have it. "None anywhere"
 * holds only when every entry of `useEverywhere` has answered and this is
 * empty: an away computer's entry there is what it last read, "reading" where
 * it never answered, and one not reached in this run has none. It reads no
 * state.
 */
export function useUnreached(): readonly Unreached[] {
  // Matter's own list for the window, by its peers: the same array while it stays.
  return (useContext(QuarkPeersContext)?.unreached as readonly Unreached[] | undefined) ?? NONE;
}

/**
 * Whether the person looking is at the computer this part's quark runs on
 * (`useComputer`): for what a view shows, such as a button that opens
 * something on that computer's own screen. Never a guard: the quark's own act
 * still runs there for an agent. Where nothing says, the person isn't there.
 */
export function useHere(): boolean {
  return useSaid()?.here ?? false;
}

const UNPLACED = "A quark's view navigates inside its window: draw it with defineUi's views";

/** Takes this window to a place: on the computer of the `On` around, else the window's own. */
export function useNavigate<Views extends ViewDefinitions>(): Navigate<Views> {
  const places = useContext(PlacesContext);
  const peer = useContext(OnContext);
  return useCallback(
    (view: string, params: unknown) => {
      if (!places) throw new Error(UNPLACED);
      if (peer) peer.navigate(places.place(view, params));
      else places.navigate(view, params);
    },
    [places, peer],
  ) as Navigate<Views>;
}

/** Brings a place forward in another of the quark's windows: on the computer
 * of the `On` around, else the window's own. */
export function useOpen<Views extends ViewDefinitions>(): Open<Views> {
  const places = useContext(PlacesContext);
  const peer = useContext(OnContext);
  return useCallback(
    (view: string, params: unknown, options?: { readonly mini?: boolean }) => {
      if (!places) throw new Error(UNPLACED);
      if (peer) peer.open(places.place(view, params), options);
      else places.open(view, params, options);
    },
    [places, peer],
  ) as Open<Views>;
}
