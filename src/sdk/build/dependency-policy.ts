import { posix } from "node:path";
import * as Schema from "effect/Schema";
import { matterFailure } from "../coded-error.ts";

/** A bundled package (`root`) that needs another version (`needed`) of a
 * package kept out of the bundle (`carried`, at `kept`). */
export class CarriedVersionConflict extends matterFailure<CarriedVersionConflict>()(
  "QUARK_CARRIED_VERSION_CONFLICT",
  {
    fields: {
      carried: Schema.String,
      kept: Schema.optionalKey(Schema.String),
      root: Schema.String,
      needed: Schema.optionalKey(Schema.String),
    },
    message: "The quark needs conflicting versions of a package.",
    agentGuidance: ({ carried, kept, root, needed }) =>
      `List ${root} in quark.json's bundleExternals too: it then travels with its own ${carried}.\n${carried} is kept out of the bundle at ${kept}, and ${root}, which is bundled, needs ${needed}.`,
    guidance: "Ask your agent to fix the quark, then try again.",
  },
) {}

/** The packages npm installed in a folder, by place, from its record of them
 * (`node_modules/.package-lock.json`): a linked local package's record is its
 * target's, at `resolved`, with the packages installed in it under that. */
export interface InstalledPackages {
  packages: Record<
    string,
    {
      link?: boolean;
      resolved?: string;
      version?: string;
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      peerDependenciesMeta?: Record<string, { optional?: boolean }>;
    }
  >;
}

/** Where npm installed `name` for the package recorded at `from`: the nearest
 * `node_modules` above it, as Node resolves. Lockfile paths always use `/`. */
export function installedPlace(entries: InstalledPackages["packages"], from: string, name: string) {
  for (let parent = from; ; parent = posix.dirname(parent)) {
    const place = posix.join(parent, "node_modules", name);
    if (entries[place]) return place;
    if (parent === "." || parent === "") return undefined;
  }
}

/** Required records reachable from one root. Each traversal owns its visited
 * set: a cycle entered from another root cannot hide a native dependency. */
export function* requiredRecords(
  entries: InstalledPackages["packages"],
  root: string,
): Generator<string> {
  const visited = new Set<string>();
  const queue = [root];
  for (let place = queue.shift(); place !== undefined; place = queue.shift()) {
    const entry = entries[place];
    const record = entry?.link ? entry.resolved : place;
    const metadata = record ? entries[record] : undefined;
    if (!record || !metadata || visited.has(record)) continue;
    visited.add(record);
    yield record;
    const peers = Object.keys(metadata.peerDependencies ?? {}).filter(
      (name) => !metadata.peerDependenciesMeta?.[name]?.optional,
    );
    for (const name of new Set([...Object.keys(metadata.dependencies ?? {}), ...peers])) {
      const found = installedPlace(entries, record, name);
      if (found) queue.push(found);
    }
  }
}

/** Refuses the bundle when one of its imports would resolve a different
 * version of a package carried beside it. */
export function carriedVersionConflict(
  entries: InstalledPackages["packages"],
  bundled: readonly string[],
  carried: readonly string[],
): CarriedVersionConflict | undefined {
  const recordOf = (place: string) => {
    const entry = entries[place];
    return entry?.link ? entry.resolved : place;
  };
  const versionAt = (place: string) => {
    const record = recordOf(place);
    return record ? entries[record]?.version : undefined;
  };
  for (const root of bundled) {
    const visited = new Set<string>();
    const queue = [`node_modules/${root}`];
    for (let place = queue.shift(); place !== undefined; place = queue.shift()) {
      const record = recordOf(place);
      const metadata = record ? entries[record] : undefined;
      if (!record || !metadata || visited.has(record)) continue;
      visited.add(record);
      const names = Object.keys({ ...metadata.dependencies, ...metadata.optionalDependencies });
      for (const name of names) {
        const found = installedPlace(entries, record, name);
        if (!found) continue;
        if (!carried.includes(name)) {
          queue.push(found);
          continue;
        }
        const version = versionAt(found);
        const kept = versionAt(`node_modules/${name}`);
        if (version !== kept)
          // From npm's own record, read as it is: said as text, whatever it holds.
          return new CarriedVersionConflict({
            carried: name,
            kept: kept === undefined ? undefined : String(kept),
            root,
            needed: version === undefined ? undefined : String(version),
          });
      }
    }
  }
  return undefined;
}
