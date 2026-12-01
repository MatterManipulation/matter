import { join } from "node:path";
import { readHeader } from "../home/home-format.ts";
import {
  backupsFolder,
  MigrationUnreadable,
  readMigrating,
  snapshotThere,
} from "../home/migrating.ts";
import type { Manifest } from "./manifest.ts";

/** The loader's own version: what a release's `minLoader` is compared with
 * (`manifest.ts`). It rises with a change to the loader that code depends
 * on, and with every change to the trusted release keys (`release-keys.ts`)
 * once a loader with them has shipped. `pnpm release` names it as each
 * release's `minLoader`, so a release made after it rises reaches an older
 * install only as its installer. */
export const LOADER_VERSION = 1;

/** What code needs of where it runs: a verified manifest's fields, or the
 * app's own code's, which are this app's platform, Electron and loader, and
 * the home formats it was built to open. */
export type Needs = Pick<
  Manifest,
  "version" | "platform" | "electron" | "minLoader" | "minHomeFormat" | "homeFormat"
>;

/** The home as the loader reads it from disk: new, a missing or empty folder,
 * which the code chosen stamps at its own format; or the format `home.json`
 * says, with what `migrating.json` says of a migration (`src/home/migrating.ts`):
 * one under way whose snapshot is there (`pending`), or the version whose
 * migration committed (`committed`). */
export type HomeAt =
  | { readonly kind: "new" }
  | {
      readonly kind: "format";
      readonly format: number;
      readonly pending?: { readonly from: number; readonly by: string };
      readonly committed?: string;
      /** Carried only for refusal words when a pending migration has no real
       * snapshot folder; eligibility still reads `format` (`to`) as frozen. */
      readonly missingSnapshot?: string;
    };

/** The home's format as `version` would open it: `home.json`'s, but under a
 * migration still pending, the format before it for every version but the
 * one migrating, which an older version opens once it has put the snapshot
 * back. */
function formatFor(home: Extract<HomeAt, { kind: "format" }>, version: string): number {
  return home.pending && home.pending.by !== version ? home.pending.from : home.format;
}

/** Where code would run: this app's platform and Electron major, its loader's
 * version, and the home. */
export interface Here {
  readonly platform: string;
  readonly electron: number;
  readonly loader: number;
  readonly home: HomeAt;
}

/** Why code doesn't run here, the first that holds in this order: one
 * that can't open the home is said as that before a new Electron or loader,
 * as no installer of it would open the home either. */
export type Unfit = "platform" | "homeOlder" | "homeNewer" | "electron" | "loader";

/**
 * The one rule every gate asks, the loader's two (`openingHome`, `choose`) and
 * a restart's (`Updates.restartsInto`): code may run only on its own
 * platform and Electron, under a loader at least its `minLoader`, on a home
 * whose format on disk is from its `minHomeFormat` to its `homeFormat`, as
 * that version opens it (`formatFor`). A new home takes the format of the
 * code chosen. Its signature is checked before:
 * code whose manifest doesn't check is no candidate.
 */
export function unfit(code: Needs, here: Here): Unfit | undefined {
  if (code.platform !== here.platform) return "platform";
  const format = here.home.kind === "format" ? formatFor(here.home, code.version) : undefined;
  if (format !== undefined && format < code.minHomeFormat) return "homeOlder";
  if (format !== undefined && format > code.homeFormat) return "homeNewer";
  if (code.electron !== here.electron) return "electron";
  if (code.minLoader > here.loader) return "loader";
  return undefined;
}

/** The home as every gate reads it, from disk, writing nothing: its header,
 * and its migration's record, which must hold with it: `from` below `to`, a
 * header at `from` or `to` while it is pending, and at `to` once it has
 * committed. While pending with its snapshot there, each version but the one
 * migrating opens the home as `from`, as the snapshot can put it back; with
 * no snapshot there, every version opens it as `to`, as the files may
 * already be changed and nothing can put them back. Committed, it changes no
 * format. Refused, HOME_FORMAT_UNREADABLE or HOME_BEFORE_RELEASE, by the
 * header (`readHeader`), and HOME_MIGRATION_UNREADABLE by a record that
 * can't be read or doesn't hold with it (`readMigrating`). */
export function readHomeAt(home: string): HomeAt {
  const header = readHeader(home);
  if (header.kind === "new") return header;
  const record = readMigrating(home);
  if (!record) return header;
  const { from, to, by, phase } = record;
  const holds =
    from < to &&
    (phase === "committed" ? header.format === to : header.format === from || header.format === to);
  if (!holds)
    throw new MigrationUnreadable({
      home,
      report: `migrating.json says ${phase} from ${from} to ${to}, and home.json says ${header.format}`,
    });
  if (phase === "committed") return { ...header, committed: by };
  return snapshotThere(home, record)
    ? { ...header, pending: { from, by } }
    : {
        kind: "format",
        format: to,
        missingSnapshot: join(backupsFolder(home), record.snapshot),
      };
}
