import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_APPEARANCE, parsePalette, themeVariables } from "../../src/sdk/appearance.ts";
import { codeFamily, FONT_FAMILIES, fontStack, resolveFont } from "../../src/sdk/fonts.ts";

const repo = fileURLToPath(new URL("../../", import.meta.url));
export function preparePairing(assets) {
  const dark = parsePalette(
    readFileSync(join(repo, "src/themes", DEFAULT_APPEARANCE.theme, "colors.toml"), "utf8"),
  );
  const light = parsePalette(
    readFileSync(join(repo, "quarks/appearance/themes/white/colors.toml"), "utf8"),
  );
  const { font } = resolveFont(DEFAULT_APPEARANCE.font);
  const mono = codeFamily(font);
  const rules = [];

  mkdirSync(join(assets, "fonts"), { recursive: true });
  for (const file of ["index.html", "pairing.css", "pairing.js"]) {
    copyFileSync(new URL(file, import.meta.url), join(assets, file));
  }
  for (const id of new Set([font.text, mono])) {
    const family = FONT_FAMILIES[id];
    for (const { file, weight } of family.files) {
      copyFileSync(join(repo, "src/renderer/assets/fonts", file), join(assets, "fonts", file));
      rules.push(
        `@font-face { font-family: "${family.name}"; src: url("./fonts/${file}"); font-weight: ${weight}; font-display: swap; }`,
      );
    }
  }
  for (const file of ["tokens.css", "form-primitives.css"]) {
    copyFileSync(join(repo, "src/renderer/styles", file), join(assets, file));
  }

  function paletteRule(selector, palette) {
    const roles = themeVariables(palette);
    return `${selector} { color-scheme: ${palette.mode}; ${Object.entries(roles)
      .map(([role, value]) => `${role}: ${value};`)
      .join(" ")} }`;
  }

  rules.push(
    `:root { --matter-font: ${fontStack(font.text)}; --matter-font-mono: ${fontStack(mono)}; }`,
    paletteRule(":root", light),
    `@media (prefers-color-scheme: dark) { ${paletteRule(":root", dark)} }`,
    paletteRule(':root[data-mode="light"]', light),
    paletteRule(':root[data-mode="dark"]', dark),
  );
  writeFileSync(join(assets, "appearance.css"), `${rules.join("\n")}\n`);
  return [light, dark];
}

if (import.meta.main) preparePairing(process.argv[2]);
