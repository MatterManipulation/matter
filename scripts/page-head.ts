// What the build puts in the page's head (`src/renderer/index.html`), which
// is drawn before Matter's styles or scripts load: Matter's dark, the
// ground a dark system's first frame takes, and the waiting line's size.
import { readFileSync } from "node:fs";
import { DEFAULT_APPEARANCE, parsePalette, themeVariables } from "../src/sdk/appearance.ts";

/** Matter's dark, as its default theme paints it. */
const defaultDark = (): string =>
  themeVariables(
    parsePalette(readFileSync(`src/themes/${DEFAULT_APPEARANCE.theme}/colors.toml`, "utf8")),
  )["--matter-backdrop"];

/** The page's head as served: its marks replaced by what they stand for. */
export function pageHead(html: string): string {
  return html
    .replace("__MATTER_DARK__", defaultDark())
    .replace(
      "/* __WAITING_SIZE__ */",
      readFileSync("src/renderer/styles/waiting-size.css", "utf8"),
    );
}
