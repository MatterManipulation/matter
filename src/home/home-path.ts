import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** Matter's home: `MATTER_HOME` when set; otherwise `~/.matter` for a packaged
 * app and `~/.matter-dev` for an unpackaged run, so a checkout never opens the
 * installed Matter's home by default. */
export const matterHome = (
  packaged: boolean,
  env: { readonly MATTER_HOME?: string | undefined } = process.env,
  userHome = homedir(),
) => resolve(env.MATTER_HOME || join(userHome, packaged ? ".matter" : ".matter-dev"));

/** Electron's own files in a home, where its single-instance lock lives too. */
export const electronDataOf = (home: string) => join(home, "electron");

/** Node's compile cache in a home: what Matter's processes compiled, kept for
 * their next start. The shell gives it to the server's process and the
 * server to each quark's (`compile-cache.ts`). */
export const compileCacheOf = (home: string) => join(home, "cache", "compile");

/** A quark's own data folder in Matter's home: its `dataDir`, kept through
 * reinstalling and removing it. */
export const quarkDataDir = (home: string, quarkId: string) => join(home, "quarks", quarkId);
