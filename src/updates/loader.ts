import type { Manifest } from "./manifest.ts";

/**
 * What the loader (`src/shell/boot.ts`, the app's `main`, the one code that
 * never updates) hands the Matter it runs. A downloaded Matter runs under the
 * loader of the app it was downloaded into, which may be older than it: this
 * stays what every loader since the first gives.
 */
export interface Loader {
  /** The folder of the code running: the app's own, or a downloaded version's. */
  root: string;
  /** That code's version. */
  version: string;
  /** The Electron major of the app, which a version must be built for. */
  electron: number;
  /** The loader's own version (`LOADER_VERSION`), which a version's
   * `minLoader` must not exceed: the installed app's, not the code's. */
  loaderVersion: number;
  /** Whether this app switches versions: packaged, and built with its release keys. */
  updates: boolean;
  /** `latest.json`'s manifest once its signature checks with the release keys
   * the loader was built with, which nothing else holds; UPDATE_UNTRUSTED
   * otherwise. The server asks it of the desk. */
  verify(text: string): Manifest;
  /** Whether this start is a try of a downloaded version not yet started
   * well, which the loader falls back from if it fails: what holds a
   * migration's commit until Matter's window connects. */
  trying: boolean;
  /** Matter's window has connected (its connection was sent its snapshot)
   * and its quarks are loading: this version started well, and is never
   * marked bad. True once that is on disk, or this start is no try; false
   * when writing it failed, so the version may yet be marked bad: a record
   * that waits on the mark stays. */
  started(): boolean;
  /** This start failed, as Matter's own start says: it counts as a try,
   * however Matter then quits. */
  failed(): void;
}

const LOADER = Symbol.for("matter.loader");

/** Where the loader leaves itself for the code it runs, before running it. */
export function setLoader(loader: Loader): void {
  (globalThis as { [LOADER]?: Loader })[LOADER] = loader;
}

/** The loader that started this Matter. */
export function loaderOf(): Loader {
  const loader = (globalThis as { [LOADER]?: Loader })[LOADER];
  if (!loader) throw new Error("Matter's main runs under its loader, dist/desktop/boot.cjs");
  return loader;
}
