import { readFile, realpath, stat } from "node:fs/promises";
import { delimiter, extname, join, resolve } from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import {
  type AboutCommands,
  type AboutLicences,
  type CommandStanding,
  type HomeCommandName,
  type ParsedLicenceNotice,
  parseLicenceNotices,
} from "../contract/about.ts";
import { Home } from "../home/home.ts";
import { HOME_COMMANDS } from "../installer/launchers.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { problemText } from "../sdk/errors.ts";
import { Kit } from "./kit.ts";
import type { LoginPath } from "./login-path.ts";

export class AboutCommandsUnreadable extends matterFailure<AboutCommandsUnreadable>()(
  "ABOUT_COMMANDS_UNREADABLE",
  {
    fields: { report: Schema.String },
    unsent: ["report"],
    message: "Matter couldn't check its terminal commands",
    guidance: "Try again.",
  },
) {}

export class AboutLicencesUnreadable extends matterFailure<AboutLicencesUnreadable>()(
  "ABOUT_LICENCES_UNREADABLE",
  {
    fields: { report: Schema.String },
    unsent: ["report"],
    message: "Matter couldn't read its open-source licences",
    guidance: "Try again.",
  },
) {}

export class AboutLicenceNotFound extends matterFailure<AboutLicenceNotFound>()(
  "ABOUT_LICENCE_NOT_FOUND",
  {
    fields: { id: Schema.String },
    message: ({ id }) => `No licence notice was found for ${id}`,
  },
) {}

const DEFAULT_WINDOWS_EXTS = [".COM", ".EXE", ".BAT", ".CMD"];

/** Candidate filenames checked in one PATH directory for `command`. */
function candidatesFor(
  command: string,
  platform: NodeJS.Platform,
  pathExt?: string,
): readonly string[] {
  if (platform !== "win32") return [command];
  if (extname(command)) return [command];
  const exts = (pathExt ?? DEFAULT_WINDOWS_EXTS.join(";"))
    .split(";")
    .map((ext) => ext.trim())
    .filter(Boolean)
    .flatMap((ext) => {
      const dotted = ext.startsWith(".") ? ext : `.${ext}`;
      return [dotted.toLowerCase(), dotted];
    });
  const unique = [...new Set(exts)];
  return [command, ...unique.map((ext) => `${command}${ext}`)];
}

/** Whether `file` is a runnable file on `platform` (follows symlinks). */
async function isRunnable(file: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    const info = await stat(file);
    if (!info.isFile()) return false;
    return platform === "win32" ? true : (info.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/** Canonical path for comparing whether two entries refer to the same launcher. */
async function canonical(file: string, platform: NodeJS.Platform): Promise<string> {
  const resolved = await realpath(file).catch(() => resolve(file));
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** First runnable match for `command` across `folders` on `platform`. */
async function findOnPath(
  command: string,
  folders: readonly string[],
  platform: NodeJS.Platform,
  pathExt?: string,
): Promise<string | undefined> {
  const names = candidatesFor(command, platform, pathExt);
  for (const folder of folders) {
    for (const name of names) {
      const candidate = join(folder, name);
      if (await isRunnable(candidate, platform)) return candidate;
    }
  }
  return undefined;
}

/** Expected launcher file in `<home>/bin` for `command` on `platform`. */
function expectedLauncher(
  binDir: string,
  command: HomeCommandName,
  platform: NodeJS.Platform,
): string {
  return join(binDir, platform === "win32" ? `${command}.cmd` : command);
}

/**
 * Checks whether Matter's `matter` and `matter-quark` launchers exist in
 * `<home>/bin` and whether the person's terminal PATH (`shellPath`) resolves
 * each one to Matter's launcher, to another program first, or not at all.
 */
export const inspectHomeCommands = Effect.fn("About.inspectHomeCommands")(function* (
  home: string,
  shellPath: LoginPath,
  platform: NodeJS.Platform = process.platform,
  pathExt: string | undefined = process.env.PATHEXT,
): Effect.fn.Return<AboutCommands, AboutCommandsUnreadable> {
  const binDir = join(home, "bin");
  const sep = platform === "win32" ? ";" : delimiter;
  const folders = shellPath.path
    .split(sep)
    .map((folder) => folder.trim())
    .filter(Boolean);
  return yield* Effect.tryPromise({
    try: async (): Promise<AboutCommands> => {
      const commands: CommandStanding[] = [];
      for (const name of HOME_COMMANDS) {
        const launcher = expectedLauncher(binDir, name, platform);
        const present = await isRunnable(launcher, platform);
        if (!present) {
          commands.push({ name, status: "missing", launcher });
          continue;
        }
        const found = await findOnPath(name, folders, platform, pathExt);
        if (!found) {
          commands.push({ name, status: "notOnPath", launcher });
          continue;
        }
        const [foundReal, launcherReal] = await Promise.all([
          canonical(found, platform),
          canonical(launcher, platform),
        ]);
        if (foundReal === launcherReal) {
          const samePath =
            (platform === "win32" ? found.toLowerCase() : found) ===
            (platform === "win32" ? launcher.toLowerCase() : launcher);
          commands.push({
            name,
            status: "onPath",
            path: found,
            ...(samePath ? {} : { target: launcher }),
          });
        } else {
          commands.push({ name, status: "shadowed", path: found, launcher });
        }
      }
      return {
        binDir,
        platform,
        commands,
        ...(shellPath.unread ? { pathUnread: true } : {}),
      };
    },
    catch: (error) => new AboutCommandsUnreadable({ report: problemText(error) }),
  });
});

/** Reads and parses Matter's own `LICENSE` and `dist/THIRD-PARTY-NOTICES.txt`
 * directly from the files the build ships under `root`. */
const readShippedNotices = Effect.fn("About.readShippedNotices")(function* (
  root: string,
): Effect.fn.Return<
  { readonly matterLicence: string; readonly notices: readonly ParsedLicenceNotice[] },
  AboutLicencesUnreadable
> {
  const licencePath = join(root, "LICENSE");
  const noticesPath = join(root, "dist", "THIRD-PARTY-NOTICES.txt");
  const [matterLicence, noticesRaw] = yield* Effect.tryPromise({
    try: () => Promise.all([readFile(licencePath, "utf8"), readFile(noticesPath, "utf8")]),
    catch: (error) => new AboutLicencesUnreadable({ report: problemText(error) }),
  });
  const trimmedLicence = matterLicence.trim();
  if (!trimmedLicence)
    return yield* new AboutLicencesUnreadable({ report: `${licencePath} is empty` });
  const notices = parseLicenceNotices(noticesRaw);
  if (!notices)
    return yield* new AboutLicencesUnreadable({
      report: `${noticesPath} could not be parsed`,
    });
  return { matterLicence: trimmedLicence, notices };
});

export const readAboutLicences = Effect.fn("About.readLicences")(function* (
  root: string,
): Effect.fn.Return<AboutLicences, AboutLicencesUnreadable> {
  const { matterLicence, notices } = yield* readShippedNotices(root);
  return {
    matterLicence,
    packages: notices.map(({ id, name, version, licence, source }) => ({
      id,
      name,
      version,
      licence,
      ...(source ? { source } : {}),
    })),
  };
});

export const readAboutLicenceText = Effect.fn("About.readLicenceText")(function* (
  root: string,
  id: string,
): Effect.fn.Return<string, AboutLicencesUnreadable | AboutLicenceNotFound> {
  const { notices } = yield* readShippedNotices(root);
  const found = notices.find((entry) => entry.id === id);
  if (!found) return yield* new AboutLicenceNotFound({ id });
  return found.text;
});

/** What Settings → About reads from this computer's server: its terminal
 * commands' PATH state and the shipped licence notices. */
export class About extends Context.Service<
  About,
  {
    readonly commands: Effect.Effect<AboutCommands, AboutCommandsUnreadable>;
    readonly licences: Effect.Effect<AboutLicences, AboutLicencesUnreadable>;
    readonly licenceText: (
      id: string,
    ) => Effect.Effect<string, AboutLicencesUnreadable | AboutLicenceNotFound>;
  }
>()("@matter/About") {
  static readonly layer = (root: string) =>
    Layer.effect(
      About,
      Effect.gen(function* () {
        const { path: home } = yield* Home;
        const { shellPath } = yield* Kit;
        return About.of({
          commands: inspectHomeCommands(home, shellPath),
          licences: readAboutLicences(root),
          licenceText: (id) => readAboutLicenceText(root, id),
        });
      }),
    );

  static readonly layerTest = (service: About["Service"]) => Layer.succeed(About, service);
}
