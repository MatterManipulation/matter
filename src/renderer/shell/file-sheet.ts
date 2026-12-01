import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fileUrl } from "../../sdk/disk.ts";
import type { Connection } from "../connections.ts";

/** A file Matter's page shows in its own sheet (`FileSheet`): its name, its
 * address as this page loads it, from where its computer serves it, and
 * that computer, whose standing the sheet follows. */
export interface FileShown {
  /** This open alone: the same file opened again is shown anew. */
  readonly id: number;
  readonly name: string;
  readonly url: string;
  readonly computer: string;
}

let shows = 0;

/** The one file Matter's sheet shows, none while none is open. */
export const fileShownAtom = Atom.keepAlive(Atom.make<FileShown | null>(null));

/** A file's name, as the last part of its path on any system. */
export const nameOf = (path: string) => path.split(/[\\/]/).at(-1) || path;

/** Shows the file at `path` of `connection`'s computer in Matter's sheet,
 * from where that computer serves it, in place of one it shows. */
export function showFile(
  registry: AtomRegistry.AtomRegistry,
  connection: Connection,
  path: string,
): void {
  shows += 1;
  registry.set(fileShownAtom, {
    id: shows,
    name: nameOf(path),
    url: fileUrl(connection.matter.served.files, path),
    computer: connection.computer.id,
  });
}
