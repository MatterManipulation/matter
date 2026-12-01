import * as Schema from "effect/Schema";
import { DATE_VERSION } from "./date-version.ts";

/** A newer Matter on disk, and how it's taken: Restart runs a downloaded
 * version; Install closes Matter and opens the installer of one that needs
 * another Electron. What Apply carries back, as the person saw it. */
export const updateReadySchema = Schema.Struct({
  version: Schema.String.check(Schema.isPattern(DATE_VERSION)),
  how: Schema.Literals(["restart", "install"]),
});
export type UpdateReady = typeof updateReadySchema.Type;

/** Where Matter's last update check stands, as Settings → General → Updates shows it. */
export type UpdateStatus =
  /** This Matter takes no updates: a development run, or a build without its release keys. */
  | { kind: "off" }
  | { kind: "checking" }
  | { kind: "upToDate" }
  /** `received` of `size` bytes, then the archive unpacked, which has no size. */
  | { kind: "downloading"; version: string; received: number; size: number }
  | { kind: "unpacking"; version: string }
  /** Built for another Electron, on Linux or with no installer in its
   * release: the site's download page has the app. */
  | { kind: "freshDownload"; version: string }
  /** A release whose code no longer opens this home's format, older than it
   * opens: this Matter can't update to it by itself, and the download page
   * has the Matter that bridges. */
  | { kind: "outOfReach"; version: string }
  /** The disk is full: the person frees space, and the next check resumes. */
  | { kind: "noSpace"; version: string }
  /** The last check failed, said in the person's words. */
  | { kind: "failed"; message: string };

export interface UpdatesView {
  /** The version of Matter running. */
  version: string;
  status: UpdateStatus;
  /** The newest Matter downloaded and checked, a version or an installer:
   * while it is on disk, whatever later checks find. */
  ready?: UpdateReady;
  /** A newer version that stopped before it started, so this one runs; the
   * next update is tried when it comes. */
  didntStart?: string;
  /** No check has read Matter's update feed and trusted it for a week: the
   * newest Matter is on its download page. */
  feedStale?: true;
}
