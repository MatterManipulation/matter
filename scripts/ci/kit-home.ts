// A home whose installed kit is the one this checkout built (`pnpm build`),
// as a Matter built from it would prepare it at its start, for
// scripts/ci/quarks.ts and scripts/ci/quark.sh. No Matter starts on it.
//
// node scripts/ci/kit-home.ts <home>: makes <home> so (again, when it is one
// already) and prints the kit's tools folder (its node and npm) on its one
// line of output. scripts/ci/quarks.ts lends providers' contracts through it
// (`lendContracts`).
import { cp, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { prepareKit } from "../../src/installer/kit.ts";
import { ledgerOf, ProcessLedger } from "../../src/owned-process.ts";
import { quarkEnvironment } from "./quark-environment.ts";

const root = resolve(import.meta.dirname, "../..");

/** Makes `home` (resolved, as matter-quark compares resolved homes) a home of
 * the kit this checkout built; its kit's packages and tools, and the
 * environment a quark's commands run in on it: its matter-quark and the kit's
 * Node and npm first on PATH. */
export const kitHome = async (home: string) => {
  const electron = createRequire(import.meta.url)("electron") as string;
  // Prepared by this run, which ends with it: nothing it starts outlives it
  // to be recorded.
  const packages = await Effect.runPromise(
    prepareKit(home, join(root, "artifacts/kit"), electron, "caller").pipe(
      Effect.provideService(
        ProcessLedger,
        ledgerOf(() => () => {}),
      ),
    ),
  );
  const tools = join(dirname(packages), "bin");
  const environment = quarkEnvironment(process.env, {
    home,
    kitTools: tools,
    npmCache: join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "npm"),
  });
  return { packages, tools, environment };
};

/** Lends each built provider's contract through `home`'s workshop, as a
 * Matter with them installed does (src/sdk/build/development.ts): the
 * contract each built quark.json names, under the workshop's node_modules,
 * and `development.json` naming it and the kit. A built quark that offers no
 * contract lends nothing. */
export const lendContracts = async (home: string, packages: string, built: readonly string[]) => {
  const contracts = join(home, "workshop", "node_modules");
  // `@matter/` is there with no contract lent, as in Matter's workshop, which
  // always holds the kit's own `@matter/` packages: `matter-quark check`
  // reads it.
  await mkdir(join(contracts, "@matter"), { recursive: true });
  for (const folder of built) {
    const { contract } = JSON.parse(await readFile(join(folder, "quark.json"), "utf8")) as {
      contract?: string;
    };
    if (contract)
      await cp(join(folder, "matter", "contract"), join(contracts, contract), { recursive: true });
  }
  await writeFile(
    join(home, "development.json"),
    JSON.stringify({ kit: relative(home, packages), packages: relative(home, contracts) }),
  );
};

if (import.meta.main) {
  const [given] = process.argv.slice(2);
  if (!given) throw new Error("node scripts/ci/kit-home.ts <home>");
  await mkdir(given, { recursive: true });
  const { tools } = await kitHome(await realpath(given));
  console.log(tools);
}
