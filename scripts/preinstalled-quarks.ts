import { cp, mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { readManifest } from "../src/home/registry.ts";
import { buildQuark } from "../src/installer/build.ts";
import { preinstalledIndex } from "../src/installer/preinstalled.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { fillKit } from "../src/sdk/build/fill-kit.ts";
import { isGenerated } from "../src/sdk/build/generated.ts";
import { isCodedFailure, matterFailure } from "../src/sdk/coded-error.ts";
import { failureAccount } from "../src/sdk/errors.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";

/** A folder of `quarks/` named otherwise than the quark it holds (`id`). */
class FolderMisnamed extends matterFailure<FolderMisnamed>()("PREINSTALLED_FOLDER_MISNAMED", {
  fields: { id: Schema.String },
  message: ({ id }) => `Its quark is ${id}`,
  guidance: ({ id }) => `Name its folder quarks/${id}.`,
}) {}
/** A quark Matter ships that didn't build: `said`, its build's own failure
 * as Matter's log says one, with its next step and what the tools said, for
 * whoever builds Matter. */
class PreinstalledBuildFailed extends matterFailure<PreinstalledBuildFailed>()(
  "PREINSTALLED_BUILD_FAILED",
  {
    fields: { folder: Schema.String, said: Schema.String },
    unsent: ["said"],
    message: ({ folder, said }) => `quarks/${folder} didn't build: ${said}`,
    guidance: "Fix what the build reports, then build Matter again.",
  },
) {}

/**
 * Builds every folder in `quarks`, each named for its quark's ID, with
 * Matter's own kit as an install builds a folder, into `output/<id>/`, then
 * writes `output/index.json`. One that doesn't build fails the whole build,
 * naming it, and leaves no index: nothing half built ships. Resolves to every
 * path it copied from `quarks`, which is what it read.
 */
export async function buildPreinstalledQuarks(
  quarks: string,
  output: string,
  environment: { packages: string; node: string },
): Promise<string[]> {
  await Effect.runPromise(
    removeTree(output).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
  );
  const names = (await readdir(quarks, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const read: string[] = [];
  for (const name of names) {
    // A copy builds, so the checkout gets no editor links or npm packages.
    const scratch = await mkdtemp(join(tmpdir(), "matter-preinstalled-"));
    try {
      await cp(join(quarks, name), scratch, {
        recursive: true,
        filter: (path) => {
          if (isGenerated(basename(path))) return false;
          read.push(path);
          return true;
        },
      });
      await Effect.runPromise(fillKit(scratch));
      // This command runs once and exits: it runs the build here, its tools'
      // processes its own, with no installed provider's contracts.
      await Effect.runPromise(
        Effect.scoped(
          Effect.flatMap(
            buildQuark({ ...environment, contracts: (use) => use([]) }, scratch, {
              moved: () => Effect.void,
            }),
            (directory) =>
              Effect.gen(function* () {
                const { id } = yield* readManifest(directory).pipe(
                  Effect.catch(({ cause }) => Effect.die(cause)),
                );
                if (id !== name) throw new FolderMisnamed({ id });
                yield* Effect.tryPromise({
                  try: () => mkdir(output, { recursive: true }),
                  catch: (error) => {
                    throw error;
                  },
                });
                yield* Effect.tryPromise({
                  try: () => cp(directory, join(output, id), { recursive: true }),
                  catch: (error) => {
                    throw error;
                  },
                });
              }).pipe(
                // Its misnamed folder is the build's to say; a disk that fails is unexpected.
                Effect.catchDefect((error) =>
                  isCodedFailure(error) ? Effect.fail(error) : Effect.die(error),
                ),
              ),
          ),
        ).pipe(
          Effect.provideService(
            ProcessLedger,
            ledgerOf(() => () => {}),
          ),
        ),
      );
    } catch (error) {
      throw new PreinstalledBuildFailed({ folder: name, said: failureAccount(error) });
    } finally {
      await Effect.runPromise(
        removeTree(scratch).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
      );
    }
  }
  await mkdir(output, { recursive: true });
  await writeFile(
    join(output, "index.json"),
    `${JSON.stringify(preinstalledIndex(names), null, 2)}\n`,
  );
  return read;
}
