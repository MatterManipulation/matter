import { createContext } from "react";
import type { WebHandle } from "../sdk/web.ts";

/**
 * How a quark's `WebSurface` asks Matter's page for a web page. Matter owns
 * each page and where it shows; a place only asks. It sits in `@matter/ui`
 * because that is the module the shell and every quark renderer share.
 */
export interface WebPagesHost {
  /** Asks for `handle`'s page at `slot`, until the answer's `release`: the
   * place that asked last shows it. `told` hears what this place holds, first
   * before `ask` returns. */
  ask(
    handle: WebHandle,
    slot: HTMLElement,
    options: WebPlaceOptions,
    told: (state: WebPlaceState) => void,
  ): WebPlace;
  /** Where the focus is in a window's own terms, while it is in a page: the
   * slot of the place showing that page, whose guest, and what the place
   * draws over it, sit outside every window. */
  focused(): HTMLElement | undefined;
}

/** What a place holds of the page it asked for. */
export type WebPlaceState =
  /** The page shows here, and what the place draws over it goes in `over`. */
  | { kind: "here"; over: HTMLElement }
  /** Another place shows it: `says` is where, in Matter's words. */
  | { kind: "elsewhere"; says: string }
  /** No place of this page can show it, as in a browser on another device:
   * `says` where it does, in Matter's words. */
  | { kind: "nowhere"; says: string }
  /** The place asked only to keep it drawn out of sight, and shows nothing. */
  | { kind: "outOfSight" }
  /** Its guest is gone, and this place's ask with it. */
  | { kind: "ended" };

export interface WebPlaceOptions {
  /** How assistive technology names the page. */
  label?: string;
  /** Covers the page while it shows here, named for assistive technology:
   * the person's input on it is theirs, and the page never keeps the focus. */
  cover?: { label: string };
  /** Keeps the page drawn at this place without showing it: it goes on
   * drawing and can be pictured, isn't seen and takes no input. */
  outOfSight?: boolean;
}

/** One place's ask. */
export interface WebPlace {
  set(options: WebPlaceOptions): void;
  /** Asks again, so the page shows here. */
  show(): void;
  /** Gives the page the person's keys, if it shows here uncovered. */
  focus(): void;
  release(): void;
}

export const WebPagesContext = createContext<WebPagesHost | null>(null);

/**
 * How a `LoopbackView` asks Matter's window for its own view of another
 * computer's `localhost`, and `useLoopbackPort` for a port of its. None where the page draws no web pages, as in a
 * browser on another device.
 */
export interface LoopbackHost {
  /** The partition the view's `<webview>` takes, once its session reaches
   * computer `computer`, until `hide`; rejects with why it can't. */
  show(computer: string): Promise<string>;
  /** Rejects with why a page at `url` on computer `computer` can't load now,
   * in the person's words, naming that computer and the address. */
  check(computer: string, url: string): Promise<void>;
  hide(computer: string): void;
  /** Carries port `port` of computer `computer`'s loopback here, which the
   * run of quark `installation` there offers (`useLoopbackPort`): the port of 127.0.0.1 it is at, until `end`;
   * `ended` hears why, once, where it ends by itself. Rejects with why it
   * can't open. */
  forward(
    computer: string,
    installation: string,
    port: number,
    ended: (why: unknown) => void,
  ): Promise<{ readonly port: number; end(): void }>;
}

export const LoopbackContext = createContext<LoopbackHost | null>(null);
