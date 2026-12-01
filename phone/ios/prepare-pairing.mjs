import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rgb } from "../../src/sdk/color.ts";
import { preparePairing } from "../pairing/prepare-pairing.mjs";

const [, , directory, catalog] = process.argv;
const palettes = preparePairing(directory);
const info = { author: "xcode", version: 1 };
function asset(name, contents) {
  const folder = join(catalog, name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "Contents.json"), JSON.stringify({ ...contents, info }));
  return folder;
}

asset("", {});
asset("MatterWindow.colorset", {
  colors: palettes.map(({ mode, background }) => {
    // Asset catalogs treat an integer string as a byte and a decimal string as a fraction.
    const [red, green, blue] = rgb(background).map((channel) => (channel / 255).toFixed(6));
    return {
      idiom: "universal",
      ...(mode === "dark" ? { appearances: [{ appearance: "luminosity", value: "dark" }] } : {}),
      color: { "color-space": "srgb", components: { red, green, blue, alpha: "1.000000" } },
    };
  }),
});
const mark = asset("MatterMark.imageset", {
  images: [{ filename: "logo.png", idiom: "universal" }],
});
copyFileSync(
  new URL("../../src/renderer/assets/logo.png", import.meta.url),
  join(mark, "logo.png"),
);
