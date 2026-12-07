// node scripts/ci/quarks.ts <folder> [<quark>... | --group <n>/<total>]: every
// quark Matter's official marketplace lists, as scripts/ci/clone-quarks.ts
// cloned them into <folder>, or the ones named, or CI's group n
// (scripts/ci/quark-groups.ts), put through its own whole check (`npm ci`, `npm run validate`, then its
// build) against the kit this tree built (`pnpm build`), as a Matter built
// from the tree would lend it: a home of its own whose installed kit it is
// (scripts/ci/kit-home.ts), whose workshop lends every provider's contract (a
// quark with a public/ folder, built first), as a Matter that installed them
// does. A quark that fails turns it red, named with its step and its first
// failure.
import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { kitHome, lendContracts } from "./kit-home.ts";
import { neededProviders, type QuarkContractInfo, quarksToCheck } from "./quark-groups.ts";
import { firstFailure, reported, run } from "./steps.ts";

/** Quarks checked at once: scaled to the runner's CPU count so each quark's
 * tests do not starve one another on a hosted runner. */
const AT_ONCE = Math.max(1, Math.min(3, Math.floor(availableParallelism() / 2)));
/** A quark whose check takes longer is stopped and counts as failed. */
const QUARK_TIMEOUT_MS = 20 * 60_000;

const [given, ...asked] = process.argv.slice(2);
if (!given)
  throw new Error("node scripts/ci/quarks.ts <folder> [<quark>... | --group <n>/<total>]");
const cloned = resolve(given);
/** What clone-quarks.ts leaves: each quark's name, cloned in its folder. */
const list = join(cloned, "quarks.json");
if (!existsSync(list)) {
  console.log(
    `::error title=The quarks weren't cloned::${cloned} holds none: clone-quarks.ts runs first.`,
  );
  process.exit(1);
}
const listed = JSON.parse(await readFile(list, "utf8")) as string[];
const selection = quarksToCheck(listed, asked);
if (!selection.ok) {
  console.log(`::error title=Which quarks to check::${selection.reason}`);
  process.exit(1);
}
const { names } = selection;
console.log(
  `Checking ${names.length} of the marketplace's ${listed.length} quarks: ${names.join(", ")}`,
);

interface Checked {
  name: string;
  failed?: { step: string; log: string };
  seconds: number;
  contractOnly?: boolean;
  steps: { install?: number; validate?: number; build?: number };
}

/** Reads each cloned quark's contract name (when it has `public/`) and its
 * declared dependencies so missing providers can be built and lent automatically. */
async function readContractInfo(
  folder: string,
  names: readonly string[],
): Promise<Map<string, QuarkContractInfo>> {
  const entries = await Promise.all(
    names.map(async (name): Promise<readonly [string, QuarkContractInfo]> => {
      const root = join(folder, name);
      let contract: string | undefined;
      if (existsSync(join(root, "public"))) {
        try {
          const manifest = JSON.parse(await readFile(join(root, "quark.json"), "utf8")) as {
            contract?: unknown;
          };
          if (typeof manifest.contract === "string" && manifest.contract.length > 0)
            contract = manifest.contract;
        } catch {
          // Invalid quark.json will be surfaced by that quark's own check.
        }
      }
      const dependencies: string[] = [];
      try {
        const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
          dependencies?: Record<string, unknown>;
          devDependencies?: Record<string, unknown>;
        };
        for (const group of [pkg.dependencies, pkg.devDependencies]) {
          if (!group || typeof group !== "object") continue;
          for (const key of Object.keys(group)) dependencies.push(key);
        }
      } catch {
        // Missing or unreadable package.json will be surfaced by that quark's own check.
      }
      return [name, { ...(contract ? { contract } : {}), dependencies }] as const;
    }),
  );
  return new Map(entries);
}

const contractInfo = await readContractInfo(cloned, listed);
const contractProviders = neededProviders(listed, names, contractInfo);
const contractOnlySet = new Set(contractProviders);
const toPrepare = listed.filter((name) => names.includes(name) || contractOnlySet.has(name));
if (contractProviders.length > 0) {
  console.log(`Lending provider contracts from: ${contractProviders.join(", ")}`);
}

// Resolved, as matter-quark compares resolved homes.
const work = await mkdtemp(join(await realpath(tmpdir()), "matter-quarks-"));
const home = join(work, "home");
const { packages, environment: quarkEnv } = await kitHome(home);

interface Quark {
  name: string;
  folder: string;
  log: string;
  started: number;
  steps: { install?: number; validate?: number; build?: number };
}

/** Runs one step of a quark; its failure, or undefined. */
const step = async (
  quark: Quark,
  name: "install" | "validate" | "build",
  command: string,
  args: string[],
  env = quarkEnv,
) => {
  const stepStarted = Date.now();
  const code = await run(command, args, {
    deadline: QUARK_TIMEOUT_MS,
    cwd: quark.folder,
    env,
    log: quark.log,
  });
  quark.steps[name] = Math.round((Date.now() - stepStarted) / 1000);
  if (code === 0) return undefined;
  const why = code === null ? `stopped after ${QUARK_TIMEOUT_MS / 60_000} minutes` : "";
  return { step: name, log: why || (await readFile(quark.log, "utf8")) };
};

/** Each of `items` through `each`, AT_ONCE at a time, started in their order
 * and answered in it, so the second pass starts them in the same order and a
 * group's time doesn't depend on which install ended first. */
const inTurn = async <T, R>(items: readonly T[], each: (item: T) => Promise<R>) => {
  const results: R[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let at = next++; at < items.length; at = next++)
        results[at] = await each(items[at] as T);
    }),
  );
  return results;
};

const seconds = (quark: Quark) => Math.round((Date.now() - quark.started) / 1000);
/** Builds a quark's installable package into the run's folder of builds. */
const build = (quark: Quark) =>
  step(quark, "build", "matter-quark", ["build", ".", "--out", join(work, "built", quark.name)]);

// First every quark installed, and each provider built, its contract lent by
// the home's workshop (src/sdk/build/development.ts).
const prepared = await inTurn(toPrepare, async (name) => {
  const quark: Quark = {
    name,
    folder: join(cloned, name),
    log: join(work, `${name}.log`),
    started: Date.now(),
    steps: {},
  };
  const failed = await step(quark, "install", "npm", [
    "ci",
    "--prefer-offline",
    "--no-audit",
    "--no-fund",
  ]);
  const provider = existsSync(join(quark.folder, "public"));
  const contractOnly = contractOnlySet.has(name);
  return {
    quark,
    provider,
    contractOnly,
    failed: failed ?? (provider ? await build(quark) : undefined),
  };
});
await lendContracts(
  home,
  packages,
  prepared
    .filter(({ provider, failed }) => provider && !failed)
    .map(({ quark }) => join(work, "built", quark.name)),
);

const contractResults: Checked[] = prepared
  .filter(({ contractOnly }) => contractOnly)
  .map(({ quark, failed }) => ({
    name: quark.name,
    ...(failed ? { failed } : {}),
    seconds: seconds(quark),
    contractOnly: true,
    steps: quark.steps,
  }));

// Then each selected quark's own whole check, and the build of each not built yet.
// If a required provider contract failed to build, fail fast instead of validating against it.
const providerFailed = contractResults.some(({ failed }) => failed !== undefined);
const selectedPrepared = prepared.filter(({ contractOnly }) => !contractOnly);
const selectedResults: Checked[] = providerFailed
  ? selectedPrepared
      .filter(({ failed }) => failed !== undefined)
      .map(({ quark, failed }) => ({
        name: quark.name,
        ...(failed ? { failed } : {}),
        seconds: seconds(quark),
        steps: quark.steps,
      }))
  : await inTurn(selectedPrepared, async ({ quark, provider, failed }) => ({
      name: quark.name,
      failed:
        failed ??
        (await step(quark, "validate", "npm", ["run", "validate"])) ??
        (provider ? undefined : await build(quark)),
      seconds: seconds(quark),
      steps: quark.steps,
    }));
const results: Checked[] = [...contractResults, ...selectedResults];

const formatSteps = (steps: Checked["steps"]) => {
  const parts = (["install", "validate", "build"] as const)
    .filter((key) => steps[key] !== undefined)
    .map((key) => `${key} ${steps[key]}s`);
  return parts.length > 0 ? `: ${parts.join(", ")}` : "";
};

for (const { name, failed, seconds, contractOnly, steps } of results.sort((a, b) =>
  a.name.localeCompare(b.name),
)) {
  const suffix = contractOnly ? "contract only, " : "";
  if (!failed) {
    console.log(`✓ ${name} (${suffix}${seconds}s${formatSteps(steps)})`);
    continue;
  }
  console.log(
    `✗ ${name}: ${failed.step} failed (${suffix}${seconds}s${formatSteps(steps)}): ${firstFailure(failed.log)}`,
  );
  reported(`Quark ${name}: ${failed.step} failed`, failed.log);
}
const red = results.filter(({ failed }) => failed).map(({ name }) => name);
if (red.length) {
  console.log(
    `${red.length} of ${results.length} quarks failed against this kit: ${red.join(", ")}`,
  );
  process.exit(1);
}
console.log(`All ${selectedResults.length} quarks pass against this kit.`);
