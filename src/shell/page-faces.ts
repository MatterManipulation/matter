import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import type { Appearance } from "../sdk/appearance-schema.ts";
import {
  codeFamily,
  FONT_FAMILIES,
  type FontFamilyId,
  fontStack,
  resolveFont,
} from "../sdk/fonts.ts";
import { type PageFace, type PageType, SHAPE_RADIUS } from "./page-rules.ts";

/** What of the person's look a page follows. */
export type PageLook = Pick<Appearance, "font" | "shape">;

/** The files a page carries of a family: every weight of the text's, which a
 * page sets in all of them; of the code's only the regular (a variable file is
 * all its weights), as a page sets code in it alone. */
const carried = (id: FontFamilyId, code: boolean) =>
  FONT_FAMILIES[id].files.filter(({ weight }) => !code || weight === "400" || weight.includes(" "));

/**
 * The faces of Matter's font families, read from `folder` (the window's
 * `assets/fonts`) as a page first needs each file, then kept for Matter's
 * life: a file is read once, not per page. A family a file of which can't be
 * read is carried in no page, which then falls back along its stack, as
 * Matter's window does; the file is logged once.
 */
export const pageFaces = Effect.fnUntraced(function* (folder: string) {
  const files = new Map<string, Effect.Effect<string | undefined>>();
  for (const family of Object.values(FONT_FAMILIES))
    for (const { file } of family.files) {
      const read = Effect.tryPromise(() => readFile(join(folder, file))).pipe(
        Effect.map((bytes): string | undefined => bytes.toString("base64")),
        Effect.catchCause((cause) =>
          Effect.as(
            Effect.logWarning(
              `${family.name} can't be carried in pages: ${file} can't be read`,
              cause,
            ),
            undefined,
          ),
        ),
      );
      files.set(file, yield* Effect.cached(read));
    }
  /** A family's faces as a page carries them, or none when a file can't be read. */
  const facesOf = (id: FontFamilyId, code: boolean) =>
    Effect.map(
      Effect.forEach(carried(id, code), ({ file, weight }) =>
        Effect.map(files.get(file) ?? Effect.succeed(undefined), (data): PageFace | undefined =>
          data === undefined ? undefined : { family: FONT_FAMILIES[id].name, weight, file, data },
        ),
      ),
      (faces): readonly PageFace[] => {
        const read = faces.filter((face) => face !== undefined);
        return read.length === faces.length ? read : [];
      },
    );
  /** The type a page is drawn in for `look`. */
  return (look: PageLook): Effect.Effect<PageType> =>
    Effect.gen(function* () {
      const { font } = resolveFont(look.font);
      const code = codeFamily(font);
      return {
        sans: fontStack(font.text),
        mono: fontStack(code),
        faces: [
          ...(yield* facesOf(font.text, false)),
          ...(code === font.text ? [] : yield* facesOf(code, true)),
        ],
        radius: SHAPE_RADIUS[look.shape],
      };
    });
});
