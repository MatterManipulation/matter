// Matter's version and its kit's are each a date and hour in UTC,
// `yyyy.mm.dd.hh`, compared part by part as numbers, never
// as semver. `pnpm package` stamps each build of the app with one, and
// electron-builder reads only the first three parts, so a build carries it as
// it is; the checkout's own package.json version is never released. The kit
// and the loader both read this module, so it imports nothing.

/** A version, whole: what a kit, a downloaded folder, a manifest and a release are named by. */
export const DATE_VERSION = /^\d{4}\.(0[1-9]|1[0-2])\.(0[1-9]|[12]\d|3[01])\.([01]\d|2[0-3])$/;

/** Whether `value` is a whole version. */
export const isVersion = (value: string) => DATE_VERSION.test(value);

/** The version a build made at `date` carries: its UTC date and hour. */
export function versionAt(date: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return [
    date.getUTCFullYear(),
    two(date.getUTCMonth() + 1),
    two(date.getUTCDate()),
    two(date.getUTCHours()),
  ].join(".");
}

/** Below zero when `a` is older than `b`, zero when they're the same, above
 * when newer: each part as a number, a missing or unreadable part as 0, as a
 * checkout's own version may be anything. */
export function compareVersions(a: string, b: string): number {
  const parts = (version: string) => version.split(".").map((part) => Number(part) || 0);
  const left = parts(a);
  const right = parts(b);
  for (let at = 0; at < Math.max(left.length, right.length); at++) {
    const difference = (left[at] ?? 0) - (right[at] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}
