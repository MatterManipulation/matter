import { createReadStream } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Platform } from "../platforms.ts";
import { type CodedFailure, isCodedFailure, matterFailure } from "../sdk/coded-error.ts";
import { compareVersions } from "../sdk/date-version.ts";
import { failureAccount, problemText } from "../sdk/errors.ts";
import { keptForMigration, removeInApp, renameInApp, writeNewInApp } from "./app-files.ts";
import { installerFolder, placedInstallers } from "./app-folder.ts";
import { checked, FileFailed, files, reads } from "./disk.ts";
import {
  type ArchiveCheck,
  type DownloadUntrusted,
  fileCheck,
  type Manifest,
  type ReleaseFile,
  releaseFileSchema,
  untrusted,
} from "./manifest.ts";
import { installerName, releaseUrl } from "./site.ts";

/** A refusal of what was downloaded, in the loader's own words (`untrusted`,
 * `manifest.ts`): the person sees nothing of it, and Matter's log says why. */
export class UpdateUntrusted extends matterFailure<UpdateUntrusted>()("UPDATE_UNTRUSTED", {
  fields: { words: Schema.String, report: Schema.String },
  message: ({ words }) => words,
}) {
  get detail() {
    return { report: this.report };
  }
}

const refusal = (refused: CodedFailure) =>
  new UpdateUntrusted({ words: refused.message, report: String(refused.detail?.report ?? "") });

/** One of the loader's checks, which throw their refusal: declared here, and
 * anything else one throws is a bug in it. */
export const trusting = <A>(check: () => A): Effect.Effect<A, UpdateUntrusted> =>
  Effect.sync(check).pipe(
    Effect.catchDefect((error) =>
      isCodedFailure(error) && error.code === "UPDATE_UNTRUSTED"
        ? Effect.fail(refusal(error))
        : Effect.die(error),
    ),
  );

/** The loader's check of `latest.json` as the desk answers it: what it
 * refuses goes back as its refusal, and anything else it throws is its bug. */
export const loaderCheck =
  (verify: (text: string) => Manifest) =>
  (text: string): Effect.Effect<Manifest, DownloadUntrusted> =>
    trusting(() => verify(text)).pipe(Effect.mapError(({ report }) => untrusted(report)));

/** `latest.json`'s `app`: the installer of a Matter built for another
 * Electron, on a Mac or Windows, from the text the loader verified,
 * whose signature covers it. It stays out of the loader's own schema, which
 * every app built with it keeps (`manifest.ts`). Absent or of another shape:
 * none. */
export function installerOf(verified: string): ReleaseFile | undefined {
  const parsed = Schema.decodeUnknownOption(releaseFileSchema)(
    (JSON.parse(verified) as { app?: unknown }).app,
  );
  return Option.getOrUndefined(parsed);
}

/** Refuses, UPDATE_UNTRUSTED, a file whose bytes don't check. */
const checkFile = (
  file: string,
  check: ArchiveCheck,
): Effect.Effect<void, UpdateUntrusted | FileFailed> =>
  Effect.andThen(
    Effect.suspend(() => checked(createReadStream(file), check)),
    trusting(() => check.finish()),
  );

/** A file that can't be read as it would open is one Matter can't trust. */
export const checkToOpen = (file: string, installer: Pick<ReleaseFile, "size" | "sha256">) =>
  checkFile(file, fileCheck(installer)).pipe(
    Effect.catchTag("FileFailed", ({ cause }) =>
      Effect.fail(refusal(untrusted(`The file can't be read: ${problemText(cause)}`))),
    ),
  );

/** An installer on disk, checked whole with the signed manifest beside it. */
export interface StagedInstaller {
  readonly version: string;
  readonly file: string;
  readonly installer: ReleaseFile;
  /** Its verified manifest: what its code opens. */
  readonly manifest: Manifest;
}

/** `latest.json`'s manifest once its signature checks with the release keys,
 * which only the loader holds: refused UPDATE_UNTRUSTED, or failing `E`
 * when the loader couldn't be asked. */
export type Verify<E> = (text: string) => Effect.Effect<Manifest, UpdateUntrusted | E>;

/** What says which installers are this Matter's to offer. */
interface Offered<E> {
  readonly home: string;
  readonly loader: { readonly version: string };
  readonly verify: Verify<E>;
  readonly platform: Platform;
  /** Where a release's files are: Matter's site, or a test's own server. */
  readonly site: string;
  /** Whether an installer of `manifest` would open this home as it is. */
  readonly opensHome: (manifest: Manifest) => Effect.Effect<boolean>;
}

/** The newest installer on disk newer than the code running, checked whole
 * as Matter starts, since its name can't vouch for it: its manifest's
 * signature, version and path, and the file's size and sha256. One that
 * doesn't check goes, and the log says why. A loader that couldn't be asked
 * fails it `E`, the folder left as it was. */
export const stagedInstaller = <E>(
  offered: Offered<E>,
): Effect.Effect<StagedInstaller | undefined, E> =>
  Effect.gen(function* () {
    const { home, loader, verify, platform, site, opensHome } = offered;
    const version = (yield* reads(() => placedInstallers(home)))
      .filter((each) => compareVersions(each, loader.version) > 0)
      .sort(compareVersions)
      .at(-1);
    const name = version && installerName(version, platform);
    if (!version || !name) return undefined;
    const folder = installerFolder(home, version);
    return yield* Effect.gen(function* () {
      const text = yield* files(() => readFile(join(folder, "latest.json"), "utf8"));
      const manifest = yield* verify(text);
      const installer = yield* trusting(() => {
        if (manifest.version !== version)
          throw untrusted(`its latest.json is ${manifest.version}'s, not ${version}'s`);
        const named = installerOf(text);
        if (!named || named.url !== releaseUrl(site, platform, name))
          throw untrusted(`its latest.json names no installer of ${version} for ${platform}`);
        return named;
      });
      const file = join(folder, name);
      yield* checkFile(file, fileCheck(installer));
      // Kept, not offered: the home may have moved past what it opens.
      if (!(yield* opensHome(manifest))) {
        yield* Effect.log(
          `Matter ${version}'s installer isn't offered: its code doesn't open this home's format as it is`,
        );
        return undefined;
      }
      return { version, file, installer, manifest } satisfies StagedInstaller;
    }).pipe(
      Effect.catchIf(
        (failed) => failed instanceof FileFailed || failed instanceof UpdateUntrusted,
        (failed) =>
          Effect.gen(function* () {
            const why = failureAccount(failed instanceof FileFailed ? failed.cause : failed);
            yield* Effect.log(`Matter ${version}'s installer isn't offered: ${why}`);
            yield* Effect.ignore(removeInApp(home, folder, "folder"));
            return undefined;
          }),
      ),
    );
  }).pipe(
    // An app folder that can't be read offers nothing: the check says so.
    Effect.catchIf(
      (failed) => failed instanceof FileFailed,
      ({ cause }) =>
        Effect.as(
          Effect.log(`Matter's installers couldn't be read: ${failureAccount(cause)}`),
          undefined,
        ),
    ),
  );

/** A download whole, checked and kept as `version`'s installer with the
 * signed manifest beside it. Failed, nothing of the folder is left. */
export const keepInstaller = Effect.fn("keepInstaller")(function* (kept: {
  readonly home: string;
  readonly version: string;
  readonly name: string;
  readonly partial: string;
  readonly installer: ReleaseFile;
  /** `latest.json` as the loader verified it, and its manifest. */
  readonly text: string;
  readonly manifest: Manifest;
}) {
  const { home, version, name, partial, installer, text, manifest } = kept;
  const folder = installerFolder(home, version);
  return yield* Effect.gen(function* () {
    yield* checkFile(partial, fileCheck(installer));
    if (!(yield* removeInApp(home, folder, "folder"))) return yield* keptForMigration(folder);
    yield* files(() => mkdir(folder, { recursive: true, mode: 0o700 }));
    if (!(yield* renameInApp(home, partial, join(folder, name))))
      return yield* keptForMigration(partial);
    // Last: a folder without its manifest never checks, so is never offered.
    yield* writeNewInApp(join(folder, "latest.json"), text);
    return { version, file: join(folder, name), installer, manifest } satisfies StagedInstaller;
  }).pipe(Effect.tapError(() => Effect.ignore(removeInApp(home, folder, "folder"))));
});
