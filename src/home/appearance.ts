import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Listeners } from "../listeners.ts";
import { DEFAULT_APPEARANCE, type Appearance as Look } from "../sdk/appearance.ts";
import { appearanceSchema, zoomLevelSchema } from "../sdk/appearance-schema.ts";
import { type Problem, problemOf } from "../sdk/errors.ts";
import type { Unsaved } from "./file.ts";
import { HomeFiles, held } from "./home-files.ts";

const FILE = "appearance.json";
const named = Schema.String.check(Schema.isMinLength(1));
const between = (minimum: number, maximum: number) =>
  Schema.Finite.check(Schema.isBetween({ minimum, maximum }));
const formatSchema = Schema.Struct({
  theme: named,
  otherTheme: Schema.optional(named),
  font: named,
  shape: Schema.Literals(["rounded", "square"]),
  density: Schema.Literals(["comfortable", "compact"]),
  zoom: Schema.optional(zoomLevelSchema),
  glass: Schema.Struct({
    blur: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 24 })),
    brightness: between(0.8, 2),
    saturation: between(1, 2),
    density: between(0.3, 1),
  }),
  backdrop: Schema.NullOr(Schema.Struct({ quark: named, name: named })),
  mark: appearanceSchema.fields.mark,
});
type Format = typeof formatSchema.Type;
const toFormat = (value: Look): Format => ({
  theme: value.theme,
  ...(value.otherTheme === undefined ? {} : { otherTheme: value.otherTheme }),
  font: value.font,
  shape: value.shape,
  density: value.density,
  ...(value.zoom === undefined || value.zoom === 0 ? {} : { zoom: value.zoom }),
  glass: {
    blur: value.glass.blur,
    brightness: value.glass.brightness,
    saturation: value.glass.saturation,
    density: value.glass.density,
  },
  backdrop: value.backdrop && { quark: value.backdrop.quark, name: value.backdrop.name },
  mark: { size: value.mark.size },
});

/** How Matter looks as the person chose, or, while their file can't be read
 * (`unread`), as it does before anyone chose. */
export interface SavedLook {
  readonly appearance: Look;
  readonly unread?: Problem;
}

/** A change of the look, with the look before it. */
export interface LookChanged {
  readonly before: Look;
  readonly after: Look;
}

/**
 * How the person chose Matter to look. A missing file is the defaults; one
 * that can't be read is too, with why, and stays on disk untouched until the
 * person saves a new choice. The theme and font IDs are kept even when
 * unavailable, so a theme file fixed or a font back in the catalogue restores
 * the choice.
 */
export class Appearance extends Context.Service<
  Appearance,
  {
    readonly current: Effect.Effect<SavedLook>;
    readonly heard: Listeners<SavedLook>["heard"];
    readonly save: (appearance: Look) => Effect.Effect<void, Unsaved>;
    /** Makes of the look, as it is saved when this change's turn comes,
     * what `edit` answers, none leaving it; answers the look before and
     * after, once saved. */
    readonly change: <E>(
      edit: (now: SavedLook) => Effect.Effect<Option.Option<Look>, E>,
    ) => Effect.Effect<Option.Option<LookChanged>, E | Unsaved>;
    readonly setZoom: (level: number) => Effect.Effect<void, Unsaved>;
  }
>()("@matter/Appearance") {
  static readonly layer: Layer.Layer<Appearance, never, HomeFiles> = Layer.effect(
    Appearance,
    Effect.gen(function* () {
      const files = yield* HomeFiles;
      const read: SavedLook = yield* files.read(FILE, formatSchema).pipe(
        Effect.map((format) => ({ appearance: toFormat(format ?? DEFAULT_APPEARANCE) })),
        Effect.catch((unreadable) =>
          Effect.succeed({ appearance: DEFAULT_APPEARANCE, unread: problemOf(unreadable) }),
        ),
      );
      const look = yield* held<SavedLook, Format>(FILE, formatSchema, read, (saved) =>
        toFormat(saved.appearance),
      );
      return {
        current: look.current,
        heard: look.heard,
        // A look saved from Settings keeps the zoom kept: only setZoom changes it,
        // so a look built before a zoom can't undo it.
        save: Effect.fn("Appearance.save")((appearance) =>
          Effect.asVoid(
            look.change((saved) =>
              Effect.succeed(
                Option.some({
                  appearance: toFormat({ ...appearance, zoom: saved.appearance.zoom }),
                }),
              ),
            ),
          ),
        ),
        // The zoom kept, as `save` keeps it.
        change: (edit) =>
          Effect.suspend(() => {
            let before = DEFAULT_APPEARANCE;
            return look
              .change((saved) =>
                Effect.map(
                  edit(saved),
                  Option.map((next) => {
                    before = saved.appearance;
                    return {
                      appearance: toFormat({ ...next, zoom: saved.appearance.zoom }),
                    };
                  }),
                ),
              )
              .pipe(Effect.map(Option.map(({ appearance: after }) => ({ before, after }))));
          }),
        setZoom: Effect.fn("Appearance.setZoom")((level) =>
          Effect.asVoid(
            look.change((saved) =>
              Effect.succeed(
                Option.some({
                  appearance: toFormat({
                    ...saved.appearance,
                    zoom: level === 0 ? undefined : level,
                  }),
                }),
              ),
            ),
          ),
        ),
      };
    }),
  );
}
