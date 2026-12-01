/** The link that shows the file at absolute `path`, where the page's start
 * says files are served (`Served`, `src/contract/start.ts`): in the app
 * another origin than Matter's page (`app://files`), served to that page
 * alone, so a file shown in a frame reads nothing more from the disk. The
 * whole path is one part of the link, so it comes back exactly as it went. */
export const fileUrl = (files: string, path: string): string =>
  `${files}/${encodeURIComponent(path)}`;

/** An absolute path on each system: a drive's on Windows, from the root
 * elsewhere. Never a network share's (`\\\\server\\share`): reaching one hands
 * the share the person's Windows credentials, and what Matter's page shows
 * from its agent could name one. */
const ABSOLUTE = { win32: /^[A-Za-z]:[\\/]/, other: /^\// };

/** An absolute path on either system, as a schema's pattern: what crosses to
 * a quark's process, which reads the path on its own system. */
export const DISK_PATH = new RegExp(`${ABSOLUTE.win32.source}|${ABSOLUTE.other.source}`);

/** Whether `path` is a file's absolute path on the disk on `platform`, as
 * `ABSOLUTE` reads it: what a link may name and a quark may open or show. */
export const isDiskPath = (path: string, platform: string): boolean =>
  !path.includes("\0") && (platform === "win32" ? ABSOLUTE.win32 : ABSOLUTE.other).test(path);

/** The absolute path the path of a `fileUrl` link names on `platform`, at
 * whatever origin the files are served, or null for any other path. */
export function diskPathOf(pathname: string, platform: string): string | null {
  const encoded = pathname.slice(1);
  if (!pathname.startsWith("/") || encoded.includes("/")) return null;
  let path: string;
  try {
    path = decodeURIComponent(encoded);
  } catch {
    return null;
  }
  return isDiskPath(path, platform) ? path : null;
}
