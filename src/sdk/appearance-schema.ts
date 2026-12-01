import * as Schema from "effect/Schema";
import { GLASS_DENSITY_MIN, MARK_SIZE } from "./appearance.ts";

// Not in `appearance.ts`: the window loads that, and holds no Effect Schema until Effect is a module it shares.
/** How windows, menus and the bottom bar are glass over the backdrop: the blur
 * of what is behind (CSS px), its brightness and saturation, and the density of
 * the window colour over it. Glass knows nothing of the backdrop it covers, so
 * the same settings suit any. */
const glassSchema = Schema.Struct({
  blur: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 24 })),
  brightness: Schema.Finite.check(Schema.isBetween({ minimum: 0.8, maximum: 2 })),
  saturation: Schema.Finite.check(Schema.isBetween({ minimum: 1, maximum: 2 })),
  density: Schema.Finite.check(Schema.isBetween({ minimum: GLASS_DENSITY_MIN, maximum: 1 })),
});
export type Glass = typeof glassSchema.Type;
/** Matter's mark, the galaxy in the title bar: its width there, in CSS pixels. */
const markWidthSchema = Schema.Int.check(
  Schema.isBetween({ minimum: MARK_SIZE.min, maximum: MARK_SIZE.max }),
);
const markSchema = Schema.Struct({ size: markWidthSchema });

/** The person's zoom in Chromium's levels (`1.2 ^ level`), multiplied by the
 * density's zoom; absent at actual size (0). Covers Chromium's 25%–500% range
 * in either density. */
export const ZOOM_LEVELS = { min: -8, max: 10 } as const;
export const zoomLevelSchema = Schema.Finite.check(
  Schema.isBetween({ minimum: ZOOM_LEVELS.min, maximum: ZOOM_LEVELS.max }),
);

export const appearanceSchema = Schema.Struct({
  theme: Schema.String.check(Schema.isMinCodePoints(1)),
  /** The theme last chosen of the other mode (dark or light), which turning
   * back to that mode chooses again; absent until the mode was turned. */
  otherTheme: Schema.optional(Schema.String.check(Schema.isMinCodePoints(1))),
  /** A font catalogue id (`src/sdk/fonts.ts`), kept as chosen even when the
   * catalogue no longer has it. */
  font: Schema.String.check(Schema.isMinCodePoints(1)),
  shape: Schema.Literals(["rounded", "square"]),
  density: Schema.Literals(["comfortable", "compact"]),
  /** The person's zoom in Chromium's levels (`1.2 ^ level`), absent at actual
   * size (0); kept beside density in `appearance.json`. */
  zoom: Schema.optional(zoomLevelSchema),
  glass: glassSchema,
  /** The background behind the windows: the quark that draws it and its name
   * there, kept as chosen even while no quark offers it; null for none, the
   * theme's plain backdrop colour. */
  backdrop: Schema.NullOr(
    Schema.Struct({
      quark: Schema.String.check(Schema.isMinCodePoints(1)),
      name: Schema.String.check(Schema.isMinCodePoints(1)),
    }),
  ),
  mark: markSchema,
});

export type Appearance = typeof appearanceSchema.Type;
