import { isDeepStrictEqual } from "node:util";
import type { InstalledQuark } from "../home/registry.ts";

/**
 * What moving the running set from `current` to `next` changes: a quark
 * added or turned on starts, one removed or turned off stops, one whose
 * package changed takes its new package, and one that failed (`failed`)
 * starts again, even on the same package (`only`, when given, is the one
 * failed quark that starts again). A quark that stays starts again too when a
 * quark it uses comes, goes, or offers other interfaces than before or was
 * built with another kit, since a quark binds what it uses as it starts.
 */
export function changeOf(
  current: readonly InstalledQuark[],
  next: readonly InstalledQuark[],
  failed: ReadonlySet<string>,
  only?: string,
) {
  // Another installation under the same ID is another quark, whatever its package.
  const running = (quark: InstalledQuark | undefined) =>
    quark?.enabled && !quark.error ? `${quark.installation}/${quark.revision}` : undefined;
  const before = new Map(current.map((quark) => [quark.manifest.id, quark]));
  const after = new Map(next.map((quark) => [quark.manifest.id, quark]));
  const ids = new Set([...before.keys(), ...after.keys()]);
  const changedIds = new Set<string>();
  for (const id of ids)
    if (
      running(before.get(id)) !== running(after.get(id)) ||
      (running(after.get(id)) !== undefined &&
        failed.has(id) &&
        (only === undefined || only === id))
    )
      changedIds.add(id);
  const staying = next.filter(
    (quark) => !changedIds.has(quark.manifest.id) && running(quark) !== undefined,
  );
  // What a consumer was told of a provider it doesn't fit names the side
  // built with the older kit, so another kit's build of the same exports
  // starts it again too.
  const offered = (quark: InstalledQuark | undefined) => [
    quark?.manifest.exports,
    quark?.manifest.builtWith,
  ];
  const rebound = (id: string) => {
    const [old, now] = [before.get(id), after.get(id)];
    return (
      running(old) === undefined ||
      running(now) === undefined ||
      !isDeepStrictEqual(offered(old), offered(now))
    );
  };
  // The quarks that stay but start again, to bind what they use anew.
  const rebinding = new Set(
    staying
      .filter((quark) =>
        [...changedIds].some(
          (id) => rebound(id) && id in (quark.manifest.optionalDependencies ?? {}),
        ),
      )
      .map((quark) => quark.manifest.id),
  );
  return { before, after, running, changedIds, staying, rebinding };
}
