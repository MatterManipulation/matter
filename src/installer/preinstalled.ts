import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { InstalledQuarks, packageHash, readManifest, sourceText } from "../home/registry.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { type Problem, problemAccount, problemOf } from "../sdk/errors.ts";
import { quarkIdSchema } from "../sdk/quark-id.ts";

/** `index.json` beside the packages Matter ships: their IDs, each package in
 * the folder named for it. */
export const preinstalledIndex = Schema.decodeUnknownSync(
  Schema.Array(quarkIdSchema).check(Schema.isUnique()),
);

class PreinstalledUnreadable extends matterFailure<PreinstalledUnreadable>()(
  "PREINSTALLED_PACKAGES_UNREADABLE",
  {
    fields: { report: Schema.String },
    message: "The quarks Matter comes with can't be read",
    guidance: "Reinstall Matter.",
  },
) {}

/** The build writes the index last, so a build that failed ships none. */
export const preinstalledQuarks = Effect.fn("preinstalledQuarks")(function* (directory: string) {
  const refusal = (error: unknown) =>
    new PreinstalledUnreadable({ report: problemOf(error).message });
  const text = yield* Effect.tryPromise({
    try: () => readFile(join(directory, "index.json"), "utf8"),
    catch: refusal,
  });
  // Keep the native JSON report and the existing serialized bytes.
  // @effect-diagnostics-next-line globalJsonInEffect:off
  return yield* Effect.try({ try: () => [...preinstalledIndex(JSON.parse(text))], catch: refusal });
});

const TRY_AGAIN = "Restart Matter, and reinstall it if this stays.";

/**
 * Brings the quarks Matter ships to the packages in `directory`, before the
 * host reads its set; nothing is fetched or built. One not installed is
 * installed from source `matter`; one installed from `matter` takes the
 * shipped package when it differs, keeping its installation, and with it its
 * data, secrets, switches and whether it is on. They can't be removed or
 * replaced (the registry refuses), so every start brings them back to what
 * this Matter ships, and one it no longer ships goes. Answers why any couldn't
 * be: Settings → Quarks shows them until the next start tries again.
 */
export const installPreinstalledQuarks = Effect.fn("installPreinstalledQuarks")(function* (
  directory: string,
) {
  const quarks = yield* InstalledQuarks;
  const ids = yield* preinstalledQuarks(directory);
  yield* quarks.forgetUnshipped(ids);
  const problems: Problem[] = [];
  for (const id of ids) {
    // Only what Matter ships is read and hashed: nothing else delays its start.
    const current = yield* quarks.loadOne(id);
    // Installed from elsewhere before Matter came with it: the person's to remove.
    if (current && current.source.kind !== "matter") {
      problems.push({
        code: "PREINSTALLED_ID_TAKEN",
        message: `${current.manifest.title}, which you installed, takes the place of a quark Matter comes with`,
        report: `${sourceText(current.source)} holds the ID ${id}`,
        guidance: `Remove ${current.manifest.title} in Settings → Quarks, then restart Matter.`,
      });
      continue;
    }
    const shipped = join(directory, id);
    // What is on disk, not only what was recorded: a package damaged since
    // is installed again, as it can't be removed and installed by hand.
    /** A step that fails as the problem names it: what failed, and the
     * package's title once it is read. */
    const named = (title: string | undefined) => (error: unknown) => ({ error, title });
    const failed = yield* Effect.gen(function* () {
      const revision = yield* packageHash(shipped).pipe(
        Effect.mapError(({ cause }) => named(undefined)(cause)),
      );
      if (current?.revision === revision && !current.error) return;
      const { title } = yield* readManifest(shipped).pipe(
        Effect.mapError(({ cause }) => named(undefined)(cause)),
      );
      // Bound to its ID: a package that holds another quark installs nothing.
      yield* quarks
        .install(shipped, {
          source: { kind: "matter" },
          target: {
            id,
            over: current
              ? { installation: current.installation, revision: current.revision }
              : null,
          },
        })
        .pipe(Effect.mapError(named(title)));
    }).pipe(
      Effect.as(undefined),
      Effect.catch((failure) => Effect.succeed(failure)),
    );
    if (failed) problems.push(problemFor(id, current, failed.title, failed.error));
  }
  return problems;
});

/** Why the quark Matter ships as `id` couldn't be installed or updated, in
 * words: the person reads it, and a code is for agents and tests. */
function problemFor(
  id: string,
  current: { manifest: { title: string } } | undefined,
  title: string | undefined,
  error: unknown,
): Problem {
  const cause = problemOf(error);
  const report = problemAccount(cause);
  return current
    ? {
        code: "PREINSTALLED_UPDATE_FAILED",
        message: `${current.manifest.title} couldn't be updated to the version this Matter comes with`,
        guidance: TRY_AGAIN,
        report,
      }
    : {
        code: "PREINSTALLED_INSTALL_FAILED",
        message: title
          ? `${title}, which Matter comes with, couldn't be installed`
          : "A quark Matter comes with couldn't be installed",
        guidance: TRY_AGAIN,
        report: `${id}: ${report}`,
      };
}
