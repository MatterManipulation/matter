// Builds tests/fixtures/frozen-package/source into package/ again, for this
// checkout's runtime, with the kit `pnpm build` made: run it with
// `pnpm frozen-package` when the frozen package's test says its runtime
// changed, or after changing its source, and commit what it writes. It
// refuses when neither changed: a package that no longer runs on this Matter
// while its runtime holds is an old package made insufficient, which bumps
// PACKAGE_EPOCH.
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { transform } from "esbuild";
import { PACKAGE_EPOCH, recordRuntime } from "../src/installer/package-runtime.ts";
import { KIT } from "../src/sdk/kit-version.ts";
import { filesDigest, packageRuntime } from "./package-runtime.ts";

const root = resolve(import.meta.dirname, "..");
const fixture = join(root, "tests/fixtures/frozen-package");
const runtime = `${PACKAGE_EPOCH} ${await packageRuntime(root)}`;
const source = await filesDigest(join(fixture, "source"));
const before = JSON.parse(await readFile(join(fixture, "built-by.json"), "utf8"));
if (before.runtime === runtime && before.source === source)
  throw new Error(
    "The runtime and the source are as the frozen package was built. If it no longer runs on this Matter, old packages are insufficient: bump PACKAGE_EPOCH (src/installer/package-runtime.ts), then run this again.",
  );
const scratch = await mkdtemp(join(tmpdir(), "matter-frozen-"));
try {
  const built = join(scratch, "package");
  execFileSync(
    process.execPath,
    [join(root, "src/sdk/dist/matter-quark.mjs"), "build", join(fixture, "source"), "--out", built],
    { stdio: "inherit" },
  );
  // Kept small: the bundles minified, the same code in fewer bytes, and
  // without their source maps, which only name lines in a stack trace.
  for (const bundle of ["matter/backend.mjs", "matter/ui.js"]) {
    await rm(join(built, `${bundle}.map`));
    const { code } = await transform(await readFile(join(built, bundle), "utf8"), {
      format: "esm",
      minify: true,
    });
    await writeFile(join(built, bundle), code);
  }
  await Effect.runPromise(
    recordRuntime(built, runtime).pipe(Effect.catch(({ cause }) => Effect.die(cause))),
  );
  await rm(join(fixture, "package"), { recursive: true, force: true });
  await cp(built, join(fixture, "package"), { recursive: true });
  const matter = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  await writeFile(
    join(fixture, "built-by.json"),
    `${JSON.stringify({ matter, kit: KIT, runtime, source }, null, 2)}\n`,
  );
} finally {
  await rm(scratch, { recursive: true, force: true });
}
