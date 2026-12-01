import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { Connection } from "../connections.ts";
import { onTheComputer } from "./connection.tsx";
import { connectionsAtom, deviceAtom } from "./registry.tsx";

/** What a quark asked Matter's own chooser for: to choose a folder or a
 * file, where to save one, or to show a file in its folder. */
export type ChooserAsk =
  | {
      readonly kind: "choose";
      readonly files: boolean;
      readonly title?: string;
      readonly extensions?: readonly string[];
    }
  | {
      readonly kind: "save";
      readonly title?: string;
      readonly suggestedName?: string;
      readonly extensions?: readonly string[];
    }
  | { readonly kind: "show"; readonly path: string };

/** Matter's chooser while it shows: for one computer's quark, answered once. */
export interface Choosing {
  /** This ask alone: another, with the same arguments or for another computer, is another. */
  readonly id: number;
  readonly connection: Connection;
  readonly ask: ChooserAsk;
  answer(path: string | null): void;
}

let asks = 0;

/** The one chooser Matter shows (`FolderChooser`), none while none is asked. */
export const choosingAtom = Atom.keepAlive(Atom.make<Choosing | null>(null));

/**
 * A folder or a file of `connection`'s computer, as the person chooses it in
 * Matter's own chooser, which lists that computer's folders: its path, or
 * null when they cancel; a file shown in its folder answers null as it
 * closes. One asked while another shows answers that one nothing, as
 * closing it would.
 */
export function chooseOn(
  registry: AtomRegistry.AtomRegistry,
  connection: Connection,
  ask: ChooserAsk,
): Promise<string | null> {
  return new Promise((resolve) => {
    registry.get(choosingAtom)?.answer(null);
    asks += 1;
    const choosing: Choosing = {
      id: asks,
      connection,
      ask,
      answer: (path) => {
        if (registry.get(choosingAtom) === choosing) registry.set(choosingAtom, null);
        resolve(path);
      },
    };
    registry.set(choosingAtom, choosing);
  });
}

/** Shows the file at `path` of `connection`'s computer in its folder: by that
 * computer's desktop where the person is at it, anywhere else in Matter's own
 * chooser, which that computer lists. */
export function showOn(
  registry: AtomRegistry.AtomRegistry,
  connection: Connection,
  path: string,
): Promise<void> {
  const here = registry.get(connectionsAtom).here;
  if (onTheComputer(registry.get(deviceAtom), connection, here))
    return connection.matter.showInFolder(path);
  void chooseOn(registry, connection, { kind: "show", path });
  return Promise.resolve();
}
