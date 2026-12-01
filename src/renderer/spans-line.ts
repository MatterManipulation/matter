import { type Asking, present } from "./computer-presentation.ts";
import type { Connections, KeptQuark, PlacedQuark } from "./connections.ts";
import { onOf } from "./quark-peers.ts";
import { hasWindow, type Runtime } from "./quark-runtime.tsx";
import { sameSource } from "./same-source.ts";
import type { ComputerRecord } from "./shell/computers.ts";

/** One computer a window of a quark can't read now. */
export interface Unread {
  readonly computer: string;
  readonly name: string;
  /** What the window's head says of it; none where the head says nothing:
   * the window's own computer away, which its away line says, and a
   * computer on its way. */
  readonly said?: string;
  /** Its installation of the quark, where it may hold the window's things:
   * what the window's `useUnreached()` names. */
  readonly installation?: string;
  /** Binds again the run whose state was lost there. */
  readonly reload?: () => void;
  /** Its quark is another version, with a window of its own to open. */
  readonly opens?: true;
}

/** Each computer of the page once, in the roster's order: the page's own,
 * then every one added here, then any other it holds. */
function roster(
  held: Connections,
  records: readonly ComputerRecord[],
): readonly { readonly id: string; readonly name: string }[] {
  const all = [
    ...(held.here ? [held.here.computer] : []),
    ...records.map((record) => record.computer),
    ...held.all.map((connection) => connection.computer),
  ];
  return all.filter((each, at) => all.findIndex((other) => other.id === each.id) === at);
}

/**
 * What a window of `quark` can't read now, each computer once, in the
 * roster's order: the one source of its head's line (`spansLine`) and of
 * what its quark is told isn't reached (`unreachedOf`), the second a
 * superset of what the first names at the window's source.
 *
 * The head says, in the same words in every quark, each other computer
 * reached that runs the quark at another version, or at the same source but
 * not ready or with its state lost there, and each computer added here that
 * is away, as every place says it (`present`), but the window's own, which
 * its away line says. The quark is told every computer that may hold its
 * things and isn't read now: one not ready, one away or on its way whose
 * quarks, as said in this run or else as the device kept them (by the
 * quark's ID: no source is kept), have it, and the window's own away. A
 * computer whose quarks the page knows nothing of has no installation to
 * name.
 */
export function unreadOf(
  quark: PlacedQuark,
  /** Each held computer's quarks as its Matter said them in this run (`saidQuarksAtom`). */
  said: ReadonlyMap<string, readonly PlacedQuark[]>,
  runtimes: Readonly<Record<string, Runtime>>,
  held: Connections,
  away: {
    /** Every computer added here (`recordsAtom`). */
    readonly records: readonly ComputerRecord[];
    readonly asking: Asking;
    /** What the device kept of each computer not said in this run (`framedQuarksAtom`'s kept). */
    readonly kept: readonly KeptQuark[];
  },
): readonly Unread[] {
  const title = quark.manifest.title;
  const id = quark.manifest.id;
  /** Its installation of the quark that may hold the window's things: as
   * its quarks were said in this run, at the window's source; else as the
   * device kept them. */
  const mayHold = (computer: string): string | undefined => {
    const listed = said.get(computer);
    if (listed) {
      const there = listed.find((each) => each.manifest.id === id && sameSource(quark, each));
      return there?.installation;
    }
    return away.kept.find((each) => each.computer === computer && each.manifest.id === id)
      ?.installation;
  };
  return roster(held, away.records).flatMap(({ id: computer, name }): Unread[] => {
    const own = computer === quark.computer;
    const connection = held.all.find((each) => each.computer.id === computer);
    if (connection?.state.kind === "live") {
      // The window's own reached: its window says its run itself.
      if (own) return [];
      const listed = said.get(computer);
      // Its quarks not said yet: told as it may hold them, said by nothing.
      if (!listed) {
        const installation = mayHold(computer);
        return installation === undefined ? [] : [{ computer, name, installation }];
      }
      const there = listed.find((each) => each.manifest.id === id);
      if (!there) return [];
      if (!sameSource(quark, there))
        return [
          {
            computer,
            name,
            said: `${title} on ${name} is another version.`,
            // Off, or with no window, it has none to open.
            ...(there.enabled && hasWindow(there) ? { opens: true as const } : {}),
          },
        ];
      const runtime = runtimes[there.installation];
      if (runtime?.phase === "ready" && !runtime.lost) return [];
      const lost = runtime?.phase === "ready" ? runtime.lost : undefined;
      return [
        {
          computer,
          name,
          said: `${title} isn't ready on ${name}.`,
          installation: there.installation,
          ...(lost ? { reload: lost.reconnect } : {}),
        },
      ];
    }
    const record = away.records.find((each) => each.computer.id === computer);
    // Where it stands, as its reach says: a try is said only where a
    // computer is drawn, by the timing rule (`useTrying`), not in this line;
    // one on its way says nothing yet. The window's own is its away line's.
    const shown = record && present(record, away.asking, false);
    const words = !own && shown?.shows ? { said: shown.words.said } : {};
    const installation = own ? quark.installation : mayHold(computer);
    return words.said === undefined && installation === undefined
      ? []
      : [{ computer, name, ...words, ...(installation === undefined ? {} : { installation }) }];
  });
}

/** What the head of a window that reads everywhere says of the computers
 * it can't read: one line, however many, and the acts it offers. */
export interface SpansLine {
  readonly words: string;
  /** Binds again the run whose state was lost there. */
  readonly reload?: () => void;
  /** The computers whose own window of the quark, at another version, opens. */
  readonly opens: readonly Pick<Unread, "computer" | "name">[];
}

/** The one quiet line of a window that reads everywhere, of what it can't
 * read (`unreadOf`); none when nothing is missing. */
export function spansLine(unread: readonly Unread[]): SpansLine | null {
  const said = unread.flatMap((each) => (each.said === undefined ? [] : [each.said]));
  if (!said.length) return null;
  const reload = unread.find((each) => each.reload)?.reload;
  const opens = unread.filter((each) => each.opens);
  return { words: said.join(" "), ...(reload ? { reload } : {}), opens };
}

/** The computers that may hold the window's quark's things and aren't read
 * now, in the roster's order: what its `useUnreached()` names. */
export function unreachedOf(
  unread: readonly Unread[],
): readonly { readonly on: string; readonly name: string }[] {
  return unread.flatMap(({ computer, name, installation }) =>
    installation === undefined ? [] : [{ on: onOf(computer, installation), name }],
  );
}
