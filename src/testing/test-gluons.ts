// A test double for Matter's gluon host (`GluonHostContext`): what a window
// holding another quark's items reaches for (`GluonList`, `GluonBox`) without
// touching `@matter/ui/host`. Defaults never fabricate success: an unspecified
// watch reports `{ state: "removed" }`, an unspecified search settles with no
// quarks, and unconfigured `turnOn` / `retry` reject explicitly.
import { GluonHostContext } from "@matter/ui/host";
import {
  type ComponentType,
  type ContextType,
  createElement,
  type ReactElement,
  type ReactNode,
} from "react";
import type { GluonRef } from "../sdk/gluons.ts";
import type { Problem } from "../sdk/problems.ts";
import { testFailure } from "./window-port.ts";

type GluonHost = NonNullable<ContextType<typeof GluonHostContext>>;

/** Where a held gluon stands, as its row draws it. */
export type TestGluonShowing =
  | { state: "opening" }
  | { state: "live"; title: string; status?: string; needsYou: boolean }
  | { state: "gone" }
  | { state: "failed"; message: string; guidance?: string }
  | { state: "unwatched"; message: string; guidance?: string }
  | { state: "off" }
  | { state: "removed" }
  | { state: "waiting"; text: string }
  | { state: "down"; text: string };

/** A quark that offers gluons, as the picker names it. */
export interface TestGluonQuark {
  readonly quark: GluonRef["quark"];
  readonly icon: string;
}

/** One quark's answer to a gluon search. */
export interface TestGluonFound {
  readonly quark: GluonRef["quark"];
  readonly icon: string;
  readonly gluons: GluonRef[];
  readonly more: boolean;
}

export interface TestGluonsOptions {
  /** The icon URL for a quark's gluons; empty string by default. */
  readonly iconOf?: (quark: GluonRef["quark"]) => string;
  /** The initial state a watched gluon reports; returning `undefined` (or
   * omitting both `describe` and `watch`) reports `{ state: "removed" }`. */
  readonly describe?: (gluon: GluonRef) => TestGluonShowing | undefined;
  readonly watch?: (gluon: GluonRef, listener: (showing: TestGluonShowing) => void) => () => void;
  /** Items a picker search finds, grouped by quark automatically; omitting
   * both `find` and `search` settles the search with no quarks. */
  readonly find?: (query: string) => readonly GluonRef[];
  readonly search?: (
    query: string,
    signal: AbortSignal,
    events: {
      asked(quarks: readonly TestGluonQuark[]): void;
      found(answer: TestGluonFound): void;
      failed(quark: TestGluonQuark, problem: Pick<Problem, "message" | "guidance">): void;
      off(quarks: readonly TestGluonQuark[]): void;
    },
  ) => void;
  /** Draws a held gluon's box; renders nothing by default. */
  readonly Box?: ComponentType<{ gluon: GluonRef; fill?: boolean; framed?: boolean }>;
  /** Called when a gluon is opened (also recorded in `opened`). */
  readonly open?: (gluon: GluonRef) => void;
  /** Handles turning on an off quark; rejects unless explicitly configured. */
  readonly turnOn?: (quark: GluonRef["quark"]) => Promise<void>;
  /** Handles retrying a failed gluon watch; rejects unless explicitly configured. */
  readonly retry?: (gluon: GluonRef) => Promise<void>;
}

/**
 * Stand-in for Matter's gluon host in a window test: `wrap(children)` provides
 * the host around a view that draws `GluonBox` or `GluonList`; `opened`
 * records every gluon opened. Unspecified watches report `{ state: "removed" }`,
 * unspecified searches settle with no quarks, and unconfigured `turnOn` and
 * `retry` reject rather than silently succeeding.
 */
export function testGluons(options: TestGluonsOptions = {}) {
  const opened: GluonRef[] = [];
  const iconOf = options.iconOf ?? (() => "");
  const host: GluonHost = {
    iconOf,
    onIcons: () => () => {},
    watch:
      options.watch ??
      ((gluon, listener) => {
        listener(options.describe?.(gluon) ?? { state: "removed" });
        return () => {};
      }),
    search:
      options.search ??
      ((query, _signal, events) => {
        if (!options.find) {
          events.asked([]);
          return;
        }
        const items = options.find(query);
        const byQuark = new Map<string, { quark: GluonRef["quark"]; gluons: GluonRef[] }>();
        for (const item of items) {
          const key = `${item.quark.id}\0${item.quark.installation}`;
          const group = byQuark.get(key) ?? { quark: item.quark, gluons: [] };
          group.gluons.push(item);
          byQuark.set(key, group);
        }
        const groups = [...byQuark.values()];
        events.asked(groups.map(({ quark }) => ({ quark, icon: iconOf(quark) })));
        for (const { quark, gluons } of groups)
          events.found({ quark, icon: iconOf(quark), gluons, more: false });
      }),
    Box: options.Box ?? (() => null),
    open: (gluon) => {
      opened.push(gluon);
      options.open?.(gluon);
    },
    turnOn:
      options.turnOn ??
      ((quark) =>
        Promise.reject(
          testFailure({
            code: "QUARK_UNAVAILABLE",
            message: `Turning on ${quark.title} is not configured in this test.`,
          }),
        )),
    retry:
      options.retry ??
      ((gluon) =>
        Promise.reject(
          testFailure({
            code: "GLUON_RETRY_FAILED",
            message: `Retrying ${gluon.title} is not configured in this test.`,
          }),
        )),
  };
  return {
    /** Every gluon opened through the host, in order. */
    opened: opened as readonly GluonRef[],
    /** Decorates `children` with this gluon host. */
    wrap: (children: ReactNode): ReactElement =>
      createElement(GluonHostContext.Provider, { value: host }, children),
  };
}
