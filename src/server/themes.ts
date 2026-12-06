import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import { Appearance as SavedAppearance, type SavedLook } from "../home/appearance.ts";
import type { Unsaved } from "../home/file.ts";
import type { InstalledQuark } from "../home/registry.ts";
import { type Listeners, listeners } from "../listeners.ts";
import {
  type AppearanceSnapshot,
  type Appearance as Look,
  parsePalette,
  resolveTheme,
  type ThemeCatalogue,
  type ThemeRecord,
  themeName,
} from "../sdk/appearance.ts";
import { QUARK_PACKAGE } from "../sdk/build/package-manifest.ts";
import { resolveFont } from "../sdk/fonts.ts";
import { QuarkSet } from "./quarks.ts";

/** A file's text, or why it can't be read. */
const textOf = (file: string) => Effect.tryPromise(() => readFile(file, "utf8"));

/** Matter's own themes, each `<id>/colors.toml` in `directory`; a theme that
 * can't be read is a notice, and a folder that isn't there holds none. */
const builtInThemes = (directory: string, notices: string[]) =>
  Effect.gen(function* () {
    const entries = yield* Effect.tryPromise(() => readdir(directory)).pipe(
      Effect.catch(({ cause }) =>
        (cause as NodeJS.ErrnoException).code === "ENOENT" ? Effect.succeed([]) : Effect.die(cause),
      ),
    );
    const themes: ThemeRecord[] = [];
    for (const id of [...entries].sort()) {
      if (id.startsWith(".")) continue;
      const palette = yield* Effect.option(
        Effect.flatMap(textOf(join(directory, id, "colors.toml")), (text) =>
          Effect.try(() => parsePalette(text)),
        ),
      );
      if (Option.isSome(palette))
        themes.push({ id, name: themeName(id), source: "built-in", palette: palette.value });
      else notices.push(`The ${themeName(id)} theme can't be used.`);
    }
    return themes;
  });

/** An installed package that brings themes: where its themes are and whose they are. */
export interface ThemePackage {
  readonly id: string;
  readonly title: string;
  /** The package's themes folder, holding `<name>/colors.toml`. */
  readonly directory: string;
  readonly names: readonly string[];
}

/** Matter's own themes, then each installed package's under its own
 * `<quark>/<name>` IDs: a theme comes in a quark, never from Matter's home.
 * None when not one theme can be read, which only an incomplete build of
 * Matter's own folder causes. */
export const loadThemes = (builtIn: string, packages: readonly ThemePackage[] = []) =>
  Effect.gen(function* () {
    const notices: string[] = [];
    const themes = new Map<string, ThemeRecord>();
    for (const theme of yield* builtInThemes(builtIn, notices)) themes.set(theme.id, theme);
    for (const quark of packages)
      for (const name of quark.names) {
        const palette = yield* Effect.option(
          Effect.flatMap(textOf(join(quark.directory, name, "colors.toml")), (text) =>
            Effect.try(() => parsePalette(text)),
          ),
        );
        if (Option.isNone(palette)) {
          notices.push(`${quark.title}'s ${themeName(name)} theme can't be used.`);
          continue;
        }
        themes.set(`${quark.id}/${name}`, {
          id: `${quark.id}/${name}`,
          name: themeName(name),
          source: "quark",
          quark: { id: quark.id, title: quark.title },
          palette: palette.value,
        });
      }
    const [first, ...rest] = themes.values();
    const catalogue: Option.Option<ThemeCatalogue> = first
      ? Option.some({ themes: [first, ...rest], notices })
      : Option.none();
    return catalogue;
  });

/** Installed packages' themes, which join Matter's own. */
const themePackages = (set: readonly InstalledQuark[]): ThemePackage[] =>
  set.flatMap((quark) =>
    quark.enabled && !quark.error && quark.manifest.themes
      ? [
          {
            id: quark.manifest.id,
            title: quark.manifest.title,
            directory: join(quark.directory, QUARK_PACKAGE.themes),
            names: quark.manifest.themes,
          },
        ]
      : [],
  );

/**
 * How the person chose Matter to look, with every theme it can paint in:
 * what the window paints from, worked out from the look as it is saved now
 * and the themes as they were last read, so what it says of either (a theme
 * gone, a look that couldn't be read) is true when it is read.
 */
export class Looks extends Context.Service<
  Looks,
  {
    readonly painted: Effect.Effect<AppearanceSnapshot>;
    /** Hears the saved appearance and its catalogue when either changes. */
    readonly heard: Listeners<AppearanceSnapshot>["heard"];
    /** Saves the person's look in the appearance store's write order. */
    readonly save: (look: Look) => Effect.Effect<void, Unsaved>;
    /** Changes the look as it is saved then, in the same write order. */
    readonly change: SavedAppearance["Service"]["change"];
    /** Saves the person's zoom in the appearance store's write order. */
    readonly setZoom: (level: number) => Effect.Effect<void, Unsaved>;
    /** Reads every theme again for `quarks`, the set installed now. It never
     * fails: a read that finds no theme, or none at all, keeps the themes the
     * window paints with, and says so. */
    readonly refresh: (quarks: readonly InstalledQuark[]) => Effect.Effect<void>;
  }
>()("@matter/Looks") {
  /** `builtIn` is Matter's own themes folder. */
  static readonly layer = (builtIn: string) =>
    Layer.effect(
      Looks,
      Effect.gen(function* () {
        const saved = yield* SavedAppearance;
        const { initial } = yield* QuarkSet;
        const read = yield* loadThemes(builtIn, themePackages(initial.quarks));
        if (Option.isNone(read))
          return yield* Effect.die(
            new Error(`Matter has no theme to paint with: none in ${builtIn} can be read`),
          );
        const catalogue = yield* Ref.make<ThemeCatalogue>(read.value);
        const paint = (look: SavedLook) => appearanceSnapshot(look, Ref.getUnsafe(catalogue));
        const painted = Effect.map(saved.current, paint);
        const changes = listeners<AppearanceSnapshot>();
        yield* saved.heard((look) => changes.tellNow(paint(look)));
        return Looks.of({
          painted,
          heard: changes.heard,
          save: saved.save,
          change: saved.change,
          setZoom: saved.setZoom,
          refresh: (quarks) =>
            Effect.gen(function* () {
              const again = yield* loadThemes(builtIn, themePackages(quarks)).pipe(
                Effect.catchCause((cause) =>
                  Effect.as(
                    Effect.logError("The themes couldn't be read again", cause),
                    Option.none<ThemeCatalogue>(),
                  ),
                ),
              );
              yield* Ref.update(catalogue, (now) =>
                Option.getOrElse(again, () => ({
                  themes: now.themes,
                  notices: ["Matter couldn't load new themes."],
                })),
              );
              yield* Effect.flatMap(painted, changes.tell);
            }),
        });
      }),
    );
}

/** What the window paints its first frame from: the look the person saved,
 * every theme, and what they should know about either. */
export function appearanceSnapshot(
  saved: SavedLook,
  catalogue: ThemeCatalogue,
): AppearanceSnapshot {
  const { appearance } = saved;
  const notices = [...catalogue.notices];
  if (saved.unread)
    notices.push("Matter can't read your appearance, so it shows its own until you choose again.");
  const { theme, missing } = resolveTheme(catalogue, appearance.theme);
  if (missing) notices.push(`Your theme isn't available, so ${theme.name} is shown.`);
  const font = resolveFont(appearance.font);
  if (font.missing) notices.push(`Your font isn't available, so ${font.font.name} is shown.`);
  return { appearance, themes: catalogue.themes, notices };
}
