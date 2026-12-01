import type { ServerStart } from "../src/contract/server.ts";

/**
 * The start values of a packaged app's server program run alone, as a
 * script forks it from the app to check it: no shell started it and no
 * loader runs it, so a pending migration refuses there as for any other
 * owner, and its version is the release's. Every script that forks the
 * server's program takes its values from here (`tests/server-alone.test.ts`).
 */
export const serverAloneStart = (alone: {
  readonly home: string;
  /** The app's own files: `resources/app`, or `Contents/Resources/app` on a Mac. */
  readonly root: string;
  /** The app's executable, which runs the server's program as Node. */
  readonly node: string;
  readonly version: string;
}): ServerStart => ({
  home: alone.home,
  root: alone.root,
  node: alone.node,
  development: false,
  locale: "en-US",
  shell: false,
  loader: { updates: false, version: alone.version, released: true },
});
