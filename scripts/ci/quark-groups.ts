// Which of the official marketplace's quarks scripts/ci/quarks.ts checks:
// every one it lists, the ones named, or one of CI's groups, which
// .github/workflows/check.yml checks side by side, a job each.

/** CI's groups, balanced by wall time so heavy quarks (`code`, `slides`) get a
 * dedicated runner while lighter quarks share a shard. Needed provider
 * contracts are discovered and built automatically by `scripts/ci/quarks.ts`.
 * Together the groups hold each quark the marketplace lists exactly once, or
 * every group fails. */
export const QUARK_GROUPS: readonly (readonly string[])[] = [
  ["code"],
  ["slides"],
  ["deep-time", "elsewhere", "screens"],
  ["jira", "devices", "pdf"],
  ["browser", "terminal", "draw", "projects"],
];

export interface QuarkContractInfo {
  readonly contract?: string;
  readonly dependencies: readonly string[];
}

/** Provider quarks outside `selected` whose contracts `selected` (directly or
 * transitively) depend on, in `listed` order. `scripts/ci/quarks.ts` builds
 * only their contracts so a heavy consumer like `code` can validate solo
 * without sharing CPU with its providers' test suites. */
export function neededProviders(
  listed: readonly string[],
  selected: readonly string[],
  info: ReadonlyMap<string, QuarkContractInfo>,
): string[] {
  const providerByContract = new Map<string, string>();
  for (const name of listed) {
    const contract = info.get(name)?.contract;
    if (contract) providerByContract.set(contract, name);
  }
  const seen = new Set(selected);
  const needed = new Set<string>();
  const queue = [...selected];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) continue;
    for (const dep of info.get(current)?.dependencies ?? []) {
      const provider = providerByContract.get(dep);
      if (!provider || seen.has(provider)) continue;
      seen.add(provider);
      needed.add(provider);
      queue.push(provider);
    }
  }
  return listed.filter((name) => needed.has(name));
}

export type Selection =
  | { readonly ok: true; readonly names: readonly string[] }
  | { readonly ok: false; readonly reason: string };

const GROUP = /^(\d+)\/(\d+)$/;

/** Where `groups` and `listed` differ: a quark in no group or in two, a
 * group's quark not listed. */
function uncovered(listed: readonly string[], groups: readonly (readonly string[])[]) {
  const grouped = groups.flat();
  const problems = [
    ...listed
      .filter((name) => !grouped.includes(name))
      .map((name) => `${name} is listed and in no group`),
    ...[...new Set(grouped)]
      .filter((name) => grouped.indexOf(name) !== grouped.lastIndexOf(name))
      .map((name) => `${name} is in more than one group`),
    ...grouped
      .filter((name) => !listed.includes(name))
      .map((name) => `${name} is in a group and not listed`),
  ];
  return problems;
}

/** The quarks to check of those `listed` (in their order), from the
 * arguments after the script's folder: none for every one, the quarks' names,
 * or `--group <n>/<total>` for group n of `groups`, which must number `total`
 * and hold exactly the quarks listed. */
export function quarksToCheck(
  listed: readonly string[],
  args: readonly string[],
  groups: readonly (readonly string[])[] = QUARK_GROUPS,
): Selection {
  if (args.length === 0) return { ok: true, names: listed };
  if (args[0] !== "--group") {
    const unknown = args.filter((name) => !listed.includes(name));
    if (unknown.length > 0)
      return {
        ok: false,
        reason: `${unknown.join(", ")}: not among the marketplace's quarks (${listed.join(", ")})`,
      };
    return { ok: true, names: listed.filter((name) => args.includes(name)) };
  }
  const [n, total] = (GROUP.exec(args[1] ?? "") ?? []).slice(1).map(Number);
  if (args.length !== 2 || n === undefined || total === undefined || n < 1 || n > total)
    return { ok: false, reason: `--group takes <n>/<total>, as 2/${groups.length}` };
  if (total !== groups.length)
    return {
      ok: false,
      reason: `CI runs ${total} groups and scripts/ci/quark-groups.ts holds ${groups.length}: one job for each`,
    };
  const problems = uncovered(listed, groups);
  if (problems.length > 0)
    return {
      ok: false,
      reason: `scripts/ci/quark-groups.ts doesn't hold each quark the marketplace lists exactly once: ${problems.join("; ")}`,
    };
  const group = groups[n - 1] ?? [];
  return { ok: true, names: listed.filter((name) => group.includes(name)) };
}
