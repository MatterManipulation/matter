import { createContext, type ReactNode } from "react";
import type { ComputerIcon } from "../sdk/computer-icons.ts";
import type { QuarkWindowPort } from "./port.ts";
import type { WindowLocation } from "./window-location.ts";

/** The quark whose UI is drawn here: its ID and installation, and whether it forks its agents. Matter provides
 * it around every element it marks as a quark's UI (`../sdk/quark-scope.ts`),
 * so a dialog drawn at the page root, outside that element, carries the mark
 * too and the quark's CSS reaches it, and the conversation components name the
 * quark's agents to Matter. It sits in `@matter/ui` because that is the module
 * the shell and every quark renderer share. */
export const QuarkScopeContext = createContext<{
  id: string;
  installation: string;
  /** Its agents' conversations offer forks: its manifest says it declares a fork hook. */
  forks?: true;
} | null>(null);

export const QuarkWindowContext = createContext<QuarkWindowPort | null>(null);

/** One connected computer's run of the window's quark, at the window's
 * source (Matter's `sameSource`), as Matter hands it to the window. */
export interface QuarkPeer {
  /** Its computer's installation of the quark, for this load of the page:
   * the same whatever its runs do, comparable, worth nothing once stored. */
  readonly on: string;
  /** Its computer, by its ID. */
  readonly computer: string;
  /** Its computer's name. */
  readonly name: string;
  /** Its computer's icon. */
  readonly icon: ComputerIcon;
  /** The quark's installation there. */
  readonly installation: string;
  /** How the run is reached. */
  readonly port: QuarkWindowPort;
  /** Whether the person looking is at that computer: Matter's own window of it. */
  readonly here: boolean;
  /** Draws `children` in that computer's scope: its conversations' host,
   * its gluons and cards, its leases, as its own window draws them. What
   * `children` read of a quark's own registry they must set inside. */
  scope(children: ReactNode): ReactNode;
  /** Holds the run as on screen while a view reads it everywhere: its pane,
   * and while the window shows, its lease, so its quark's work runs. */
  hold(): () => void;
  /** Takes the window to `at` on that computer (Matter's one rule for it). */
  navigate(at: WindowLocation): void;
  /** Brings `at` on that computer forward in another of the quark's windows. */
  open(at: WindowLocation, options?: { readonly mini?: boolean }): void;
}

/** The window's own computer and its quark there, whether its run is
 * bound now or not (an away computer's window stays). */
export interface QuarkOwner {
  /** As `QuarkPeer.on` names it. */
  readonly on: string;
  readonly computer: string;
  readonly name: string;
  readonly icon: ComputerIcon;
  readonly installation: string;
  /** Whether the person looking is at that computer. */
  readonly here: boolean;
}

/** What a quark's window may read: its owner, and the runs bound now, in
 * the page's order of computers, the same in every window. */
export interface QuarkPeers {
  readonly owner: QuarkOwner;
  readonly all: readonly QuarkPeer[];
  /** Every computer that may hold the quark's things and isn't read now,
   * in the roster's order, the window's own when it is away: a superset of
   * those Matter's line over the window names (`useUnreached`). */
  readonly unreached: readonly { readonly on: string; readonly name: string }[];
  /** Whether the quark's `view` opens with no params: what `RunOn` shows
   * on another computer. */
  opensEmpty(view: string): boolean;
  /** A view of the window reads everywhere, until the answer is called:
   * the window's head then says what it can't read. */
  reading(): () => void;
  /** Says something to the person, as Matter's notices do. */
  say(words: string): void;
}

export const QuarkPeersContext = createContext<QuarkPeers | null>(null);

/** What the page knows now of each computer's installation of a quark it
 * holds, by `on` (`QuarkPeer.on`), whether its run is reached or not: one
 * for the page, which outlives every window. */
export interface QuarkRuns {
  /** Its computer's name, while the page holds that computer. */
  nameOf(on: string): string | undefined;
  /** Its run now: reached, with its port and the revision it runs; waiting
   * while its computer is away or its quark between runs; gone once the
   * page holds that computer's quark no more. */
  runOf(on: string): RunNow;
  /** Hears each change of what `runOf` may answer, until the returned
   * function is called. */
  subscribe(changed: () => void): () => void;
}

/** An installation's run as the page has it now (`QuarkRuns.runOf`). */
export type RunNow =
  | { readonly kind: "reached"; readonly port: QuarkWindowPort; readonly revision: string }
  | { readonly kind: "waiting"; readonly revision: string }
  | { readonly kind: "gone" };

export const QuarkRunsContext = createContext<QuarkRuns | null>(null);
