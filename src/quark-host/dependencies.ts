import type { InstalledQuark } from "../home/registry.ts";
import type { QuarkManifest } from "../sdk/contracts.ts";
import { compareVersions } from "../sdk/date-version.ts";
import type { DependencyRefusal } from "../sdk/dependency-unavailable.ts";
import { versionRoute } from "../sdk/routes.ts";

/** What a consumer uses of one provider, as its build recorded it. */
type Used = NonNullable<QuarkManifest["optionalDependencies"]>[string];

/** Why a provider doesn't offer what a consumer was built for, by the first
 * interface it doesn't fit: `changed` or `removed` when it exports that
 * version without a member the consumer was built against, as it was, the
 * package built with the older kit `stale` (both, when it is one kit);
 * `moved-on` when it offers a newer version and not that one, so the
 * consumer's source moves; `behind` when it offers only older ones, or none. */
export type Misfit =
  | {
      kind: "changed" | "removed";
      service: string;
      version: number;
      member: string;
      stale: "consumer" | "provider" | "both";
    }
  | { kind: "moved-on" | "behind"; service: string; version: number; offered: number[] };

/** Why `provider` doesn't offer what `consumer` was built against, or
 * undefined when it does: each interface it uses at the version its source
 * names, with every member it was built against there as it was. A member
 * the provider added fits. */
export function misfit(consumer: QuarkManifest, provider: QuarkManifest): Misfit | undefined {
  const used = consumer.optionalDependencies?.[provider.id] ?? {};
  for (const [service, { version, members }] of Object.entries(used)) {
    const versions = provider.exports?.[service] ?? {};
    const exported = versions[String(version)];
    if (exported === undefined) {
      const offered = Object.keys(versions)
        .map(Number)
        .sort((a, b) => a - b);
      const kind = offered.some((each) => each > version) ? "moved-on" : "behind";
      return { kind, service, version, offered };
    }
    for (const [member, fingerprint] of Object.entries(members)) {
      const now = Object.hasOwn(exported, member) ? exported[member] : undefined;
      if (now === fingerprint) continue;
      // Unequal fingerprints don't say which side is stale: a contract may read
      // a kit constant. The package built with the older kit is.
      const order = compareVersions(consumer.builtWith ?? "", provider.builtWith ?? "");
      const stale = order < 0 ? "consumer" : order > 0 ? "provider" : "both";
      return { kind: now === undefined ? "removed" : "changed", service, version, member, stale };
    }
  }
  return undefined;
}

/** What a misfit means, by the quarks' titles: the refusal of the consumer's
 * calls through that provider's handle, whose message names which quark to
 * update, as its warning does, and whose agent guidance alone names the
 * member that moved and what each side has: the person acts on the quark. */
export function misfitRefusal(
  wrong: Misfit,
  consumer: string,
  provider: string,
): DependencyRefusal & { warning: string } {
  const [until, agentGuidance] = reasonOf(wrong, consumer, provider);
  return {
    message: `${consumer} runs without ${provider} until ${until}.`,
    agentGuidance,
    warning: `It runs without ${provider} until ${until}`,
  };
}

/** Until what a consumer runs without its provider, and what an agent reads of why. */
function reasonOf(wrong: Misfit, consumer: string, provider: string): [string, string] {
  const { service, version } = wrong;
  if ("offered" in wrong) {
    const offered = wrong.offered.length
      ? wrong.offered
          .map((each) => `v${each}`)
          .join(", ")
          .replace(/, (v\d+)$/, " and $1")
      : `no version of ${service}`;
    return wrong.kind === "moved-on"
      ? [
          `${consumer} is updated for this ${provider}`,
          `${consumer} uses ${service} v${version}, and ${provider} offers ${offered}. ${consumer}'s source moves to one of them in its uses, then it is installed again.`,
        ]
      : [
          `${provider} is updated`,
          `${consumer} uses ${service} v${version}, and ${provider} offers ${offered}.`,
        ];
  }
  const moved =
    wrong.kind === "changed"
      ? `${provider}'s ${service} v${version} has another ${wrong.member} than ${consumer} was built against`
      : `${provider}'s ${service} v${version} has no ${wrong.member}, which ${consumer} was built against`;
  if (wrong.stale === "consumer")
    return [
      `${consumer} is updated for this ${provider}`,
      `${moved}, and ${consumer} was built with an older kit. ${consumer} is built again against this ${provider}'s contract (where it carries a copy, the copy is taken again first), and its type check names what changed.`,
    ];
  if (wrong.stale === "provider")
    return [
      `${provider} is installed again`,
      `${moved}, and ${provider} was built with an older kit, which its contract may read. Installing ${provider} again builds it with this Matter's kit.`,
    ];
  return [
    `${consumer} or ${provider} is updated`,
    `${moved}, and both were built with the same kit: one was built from another ${service} v${version}. ${consumer} built again against this ${provider}'s contract fits (where it carries a copy, the copy is taken again first).`,
  ];
}

/** Where each interface a consumer uses of one provider is served: the route
 * of the version it was built for. */
export const routesOf = (used: Used) =>
  Object.entries(used).map(([address, { version }]) => versionRoute(address, version));

/** Whether a consumer binds `provider` as it starts: it runs, and fits what
 * the consumer was built against. The one rule for the host's bindings and
 * for which dependencies can make a cycle. */
export const binds = (consumer: QuarkManifest, provider: InstalledQuark | undefined) =>
  provider?.enabled === true &&
  !provider.error &&
  misfit(consumer, provider.manifest) === undefined;

/** Resolve only declared package dependencies. Runtime service availability is
 * checked after each provider activates; no package is installed implicitly.
 * Every dependency is optional: a provider missing, off, broken or not
 * offering what it was built for leaves its consumer running without it,
 * with a warning. Only the quarks on a cycle fail, whichever is visited first; a
 * quark outside one that uses it runs without it. Providers come before their
 * consumers in `ordered`. */
export function dependencyPlan(installed: readonly InstalledQuark[]) {
  const byId = new Map(installed.map((quark) => [quark.manifest.id, quark]));
  const running = new Map(
    installed
      .filter((quark) => quark.enabled && !quark.error)
      .map((quark) => [quark.manifest.id, quark]),
  );
  /** A quark as the person knows it: its title, its ID only when it isn't installed. */
  const titleOf = (id: string) => byId.get(id)?.manifest.title ?? id;
  /** The providers a quark binds as it starts, the only ones a cycle can run through. */
  const usedBy = (id: string) => {
    const consumer = running.get(id)?.manifest;
    return Object.keys(consumer?.optionalDependencies ?? {}).filter(
      (provider) => consumer && binds(consumer, running.get(provider)),
    );
  };
  // Tarjan's strongly connected components: each comes out after every one
  // it uses, so the order is providers first.
  const components: string[][] = [];
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const strong = (id: string) => {
    index.set(id, index.size);
    low.set(id, index.get(id) ?? 0);
    stack.push(id);
    onStack.add(id);
    for (const provider of usedBy(id)) {
      if (!index.has(provider)) {
        strong(provider);
        low.set(id, Math.min(low.get(id) ?? 0, low.get(provider) ?? 0));
      } else if (onStack.has(provider))
        low.set(id, Math.min(low.get(id) ?? 0, index.get(provider) ?? 0));
    }
    if (low.get(id) !== index.get(id)) return;
    const component: string[] = [];
    for (let member = stack.pop(); member !== undefined; member = stack.pop()) {
      onStack.delete(member);
      component.push(member);
      if (member === id) break;
    }
    components.push(component);
  };
  for (const id of running.keys()) if (!index.has(id)) strong(id);

  const errors = new Map<string, { status: "failed"; error: string }>();
  for (const component of components)
    if (component.length > 1 || usedBy(component[0] ?? "").includes(component[0] ?? ""))
      for (const id of component) {
        const others = component.filter((member) => member !== id).map(titleOf);
        errors.set(id, {
          status: "failed",
          error: others.length
            ? `It and ${others.join(" and ")} need each other`
            : "It needs itself",
        });
      }
  const ordered: InstalledQuark[] = [];
  const warnings = new Map<string, string[]>();
  /** What no longer fits a provider, for the quark's log alone. */
  const logged = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, id: string, line: string) =>
    map.set(id, [...(map.get(id) ?? []), line]);
  for (const id of components.flat()) {
    const quark = running.get(id);
    if (!quark || errors.has(id)) continue;
    for (const providerId of Object.keys(quark.manifest.optionalDependencies ?? {})) {
      const provider = byId.get(providerId);
      // One the person hasn't installed or turned on is their choice, not a
      // problem. One that broke, or doesn't fit, is.
      if (!provider?.enabled) continue;
      const title = titleOf(providerId);
      if (provider.error || errors.has(providerId)) {
        add(warnings, id, `It runs without ${title}, which isn't running`);
        continue;
      }
      const wrong = misfit(quark.manifest, provider.manifest);
      if (wrong) {
        const refusal = misfitRefusal(wrong, quark.manifest.title, title);
        add(logged, id, `${refusal.message} ${refusal.agentGuidance}`);
        add(warnings, id, refusal.warning);
      }
    }
    ordered.push(quark);
  }
  return { ordered, errors, warnings, logged };
}
