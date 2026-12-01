import { closeSync, mkdirSync, openSync, rmSync } from "node:fs";
import { extname, join } from "node:path";
import type { DownloadItem, Session, WebContents } from "electron";
import { APP_ORIGINS } from "../contract/page-files.ts";
import type { PageSaved } from "../sdk/desktop.ts";

/** Where a blob Matter's own page made is: its origin's. */
const PAGE_BLOBS = `blob:${APP_ORIGINS.matter}/`;

/** Whether a download is a copy Matter's own page made (Save a copy): started
 * by its origin, of a blob its origin made, and nothing else on the way. A
 * file shown in a frame of the page runs sandboxed, in an origin of its own
 * that Electron reports as "null", so neither its links nor its blobs are. */
const pageOwn = (item: DownloadItem) =>
  item.getInitiatorOrigin() === APP_ORIGINS.matter &&
  item.getURLChain().every((url) => url.startsWith(PAGE_BLOBS));

/** How many other names a copy tries ("name (1).ext" on) before it fails. */
const OTHER_NAMES = 999;

/**
 * A path for a file named `name` in `folder` that no file has: `name`, else
 * "stem (1).ext", "stem (2).ext" and on. It is made there, empty and only the
 * person's, as it is found, so no other save takes it and nothing is
 * replaced. Its name is the last part of `name` on any system.
 */
function freePath(folder: string, name: string): string {
  const own = name.split(/[\\/]/).at(-1)?.trim() || "download";
  const ending = extname(own);
  const stem = own.slice(0, own.length - ending.length);
  mkdirSync(folder, { recursive: true });
  for (let other = 0; other <= OTHER_NAMES; other += 1) {
    const path = join(folder, other === 0 ? own : `${stem} (${other})${ending}`);
    try {
      closeSync(openSync(path, "wx", 0o600));
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new Error(`No free name for ${own} in ${folder}`);
}

/**
 * Saves each copy Matter's own page hands the browser (`pageOwn`) into the
 * person's Downloads folder (`folder()`), under a name no file there has
 * (`freePath`), and says where it went, or that it failed (`told`). Any other
 * download of Matter's window, as one a file shown in a frame starts by
 * itself, is cancelled before its first byte, leaving nothing and telling the
 * page nothing. Electron's own turn sets the place: unset, Electron decides
 * by itself, and from Matter's page it saved nothing and asked nothing.
 * Another window's downloads are left alone.
 */
export function savePageDownloads(
  session: Session,
  page: WebContents,
  folder: () => string,
  told: (saved: PageSaved) => void,
): void {
  session.on("will-download", (event, item, from) => {
    if (from !== page) return;
    if (!pageOwn(item)) return event.preventDefault();
    const name = item.getFilename();
    let path: string;
    try {
      path = freePath(folder(), name);
    } catch {
      item.cancel();
      told({ name, failed: true });
      return;
    }
    item.setSavePath(path);
    item.once("done", (_done, state) => {
      if (state === "completed") return told({ name: path.split(/[\\/]/).at(-1) ?? name, path });
      // What it reserved, or began to write, goes with it.
      rmSync(path, { force: true });
      told({ name, failed: true });
    });
  });
}
