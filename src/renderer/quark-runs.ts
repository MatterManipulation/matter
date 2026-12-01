import type { QuarkRuns, RunNow } from "@matter/ui/host";
import { type Connections, connectionOf, type PlacedQuark } from "./connections.ts";
import { onOf } from "./quark-peers.ts";
import { type Runtime, runs } from "./quark-runtime.tsx";

/** What the page holds now, read at each ask: a page's runs outlive every
 * window that asked. */
export interface PageNow {
  readonly held: Connections;
  /** Each held computer's quarks as its Matter has said them in this run of
   * the page, by computer; one whose state is unread or failed has none
   * (`saidQuarksAtom`). */
  readonly said: ReadonlyMap<string, readonly PlacedQuark[]>;
  readonly runtimes: Readonly<Record<string, Runtime>>;
}

/**
 * The page's answers by `on` (`QuarkRuns`), over what it holds `now`, and
 * `changed`, which the page calls once what it holds changed: a computer
 * away or back (its bridge's return is that sign), its list read, a
 * quark's run bound or gone, a computer or a quark removed. One for the
 * page's life.
 *
 * A quark is gone only on its absence for sure: its computer no longer held
 * here, or that computer's list read and the installation not in it. While
 * the list is unread (a computer back on a new bridge, before its state
 * answers) or its read failed, the quark stands as it last did, waiting.
 */
export function quarkRuns(now: () => PageNow): { runs: QuarkRuns; changed(): void } {
  const heard = new Set<() => void>();
  /** Each `on`'s placement as a list last said it. */
  const last = new Map<string, PlacedQuark>();
  /** The page's lists by `on`, made once per snapshot of them: each ask is a
   * lookup, however many parts ask (a row each). */
  let indexed: { said: PageNow["said"]; byOn: ReadonlyMap<string, PlacedQuark> } | undefined;
  const listedOf = (said: PageNow["said"]) => {
    if (indexed?.said !== said) {
      const byOn = new Map<string, PlacedQuark>();
      for (const quarks of said.values())
        for (const each of quarks) byOn.set(onOf(each.computer, each.installation), each);
      indexed = { said, byOn };
    }
    return indexed.byOn;
  };
  const placed = (on: string) => {
    const { held, said } = now();
    const listed = listedOf(said).get(on);
    if (listed) last.set(on, listed);
    const quark = listed ?? last.get(on);
    const connection = quark && connectionOf(held, quark.computer);
    // Read, and not in it: removed there.
    if (!quark || !connection || (!listed && said.has(quark.computer))) return undefined;
    return { quark, connection, listed: listed !== undefined };
  };
  const runOf = (on: string): RunNow => {
    const there = placed(on);
    if (!there) return { kind: "gone" };
    const { quark, connection, listed } = there;
    const runtime = now().runtimes[quark.installation];
    // The run its descriptor names, bound and not lost: the loader may still
    // hand the run before's port while the quark stops or names a newer one.
    return listed &&
      connection.state.kind === "live" &&
      runtime?.phase === "ready" &&
      runtime.ui.port &&
      runs(quark, runtime)
      ? { kind: "reached", port: runtime.ui.port, revision: quark.revision }
      : { kind: "waiting", revision: quark.revision };
  };
  return {
    runs: {
      nameOf: (on) => placed(on)?.connection.computer.name,
      runOf,
      subscribe: (changed) => {
        heard.add(changed);
        return () => void heard.delete(changed);
      },
    },
    changed: () => {
      for (const changed of [...heard]) changed();
    },
  };
}
