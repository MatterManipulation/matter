// node scripts/ci/clone-quarks.ts <folder>: clones the official marketplace
// and every quark it lists, at their main, anonymously into <folder> as source
// alone (each `.git` removed) for scripts/ci/quarks.ts. Imports nothing outside
// scripts/ci, so it runs before installing dependencies.
//
// By default every clone failure fails the job. Only when OFFICIAL_QUARKS_PRIVATE
// is explicitly "true" does the script skip cloning, write a notice and job
// summary stating it checked nothing, and output `cloned=false`.
import { appendFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { anonymousGitEnvironment, QUARKS_PRIVATE_VAR, quarksMode } from "./quark-environment.ts";
import { run } from "./steps.ts";

const MARKETPLACE = "https://github.com/MatterManipulation/quarks.git";
/** A clone that takes longer is stopped and fails the job. */
const CLONE_TIMEOUT_MS = 5 * 60_000;

const [given] = process.argv.slice(2);
if (!given) throw new Error("node scripts/ci/clone-quarks.ts <folder>");

function setCloned(cloned: boolean) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `cloned=${cloned}\n`);
}

const mode = quarksMode(process.env[QUARKS_PRIVATE_VAR]);
if (mode.action === "skip") {
  console.log(`::notice title=Official quarks check skipped::${mode.summary}`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${mode.summary}\n`);
  setCloned(false);
  process.exit(0);
}

const folder = resolve(given);
const git = anonymousGitEnvironment(process.env);
const logs = join(folder, "..", "clone-logs");
await mkdir(folder, { recursive: true });
await mkdir(logs, { recursive: true });

type CloneResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly url: string; readonly output: string };

/** Clones `url`'s main into `into` anonymously, as source alone. */
async function clone(url: string, into: string, logName: string): Promise<CloneResult> {
  const log = join(logs, `${logName}.log`);
  const code = await run(
    "git",
    [
      "-c",
      "credential.helper=",
      "clone",
      "--quiet",
      "--depth",
      "1",
      "--branch",
      "main",
      "--",
      url,
      into,
    ],
    { cwd: folder, env: git, log, deadline: CLONE_TIMEOUT_MS },
  );
  if (code !== 0) {
    const output = await readFile(log, "utf8").catch(() => "");
    return {
      ok: false,
      url,
      output: output.trim() || (code === null ? "timed out" : `exit ${code}`),
    };
  }
  await rm(join(into, ".git"), { recursive: true, force: true });
  return { ok: true };
}

function fail(failures: readonly Extract<CloneResult, { readonly ok: false }>[]): never {
  for (const failed of failures)
    console.log(`::error title=Cloning ${failed.url} failed::${failed.output}`);
  process.exit(1);
}

const marketplace = join(folder, "..", "marketplace");
const marketplaceResult = await clone(MARKETPLACE, marketplace, "marketplace");
if (!marketplaceResult.ok) fail([marketplaceResult]);

const listed = JSON.parse(await readFile(join(marketplace, "marketplace.json"), "utf8")) as {
  quarks: (string | { url: string })[];
};
// Each entry is a pin or a URL: either way, its repository's main is checked.
const quarks = listed.quarks.map((entry) => (typeof entry === "string" ? entry : entry.url));
const names = quarks.map((url) => basename(url, ".git").replace(/^quark-/, ""));
const results = await Promise.all(
  quarks.map((url, at) => {
    const name = names[at] ?? `quark-${at}`;
    return clone(url, join(folder, name), name);
  }),
);
const failures = results.filter(
  (result): result is Extract<CloneResult, { readonly ok: false }> => !result.ok,
);
if (failures.length > 0) fail(failures);

// What scripts/ci/quarks.ts reads for the quarks to check, in the marketplace's order.
await writeFile(join(folder, "quarks.json"), JSON.stringify(names));
setCloned(true);
console.log(`Cloned the marketplace's ${names.length} quarks: ${names.join(", ")}`);
