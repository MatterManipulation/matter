import { codeFamily, FONT_FAMILIES, type FontChoice, type FontFamilyId } from "../sdk/fonts.ts";

const families = new Map<FontFamilyId, Promise<boolean>>();

/** Registers a family's files with the document and loads them, once; a family
 * Matter doesn't paint with is never fetched. Text shows in the fallback while
 * the files load. Answers whether every file loaded: one that fails leaves the
 * fallback showing, says so in the console, and is tried again next time.
 * Without the FontFace API (jsdom) there is nothing to load. */
function loadFamily(id: FontFamilyId): Promise<boolean> {
  const known = families.get(id);
  if (known) return known;
  if (typeof FontFace === "undefined") return Promise.resolve(true);
  const family = FONT_FAMILIES[id];
  const faces = family.files.map(
    ({ file, weight }) =>
      new FontFace(family.name, `url("./assets/fonts/${file}")`, { weight, display: "swap" }),
  );
  for (const face of faces) document.fonts.add(face);
  const loading = Promise.allSettled(faces.map((face) => face.load())).then((results) => {
    const failed = results.filter((result) => result.status === "rejected");
    if (failed.length === 0) return true;
    console.error(`${family.name} didn't load`, ...failed.map((result) => result.reason));
    // The whole family goes, so the next try registers it afresh.
    for (const face of faces) document.fonts.delete(face);
    families.delete(id);
    return false;
  });
  families.set(id, loading);
  return loading;
}

/** A choice's families, and the one for code and data; whether they all loaded. */
export function loadFont(font: FontChoice): Promise<boolean> {
  const ids = new Set<FontFamilyId>([font.text, font.display ?? font.text, codeFamily(font)]);
  return Promise.all([...ids].map(loadFamily)).then((loaded) => loaded.every(Boolean));
}
