import { HOME_FORMAT, MIN_HOME_FORMAT } from "../src/home/home-format.ts";
import { openingHome } from "../src/shell/home-opening.ts";

/** The loader's first gate on `home`, as a development run takes it: the app's own
 * code alone, opening `formats`. */
export const openingAsBundled = (
  home: string,
  formats = { homeFormat: HOME_FORMAT, minHomeFormat: MIN_HOME_FORMAT },
) =>
  openingHome({
    home,
    bundled: {
      root: "/app",
      version: "2026.11.01.10",
      ...formats,
    },
    here: { platform: "linux-x64", electron: 43 },
    keys: undefined,
    log: () => {},
  });
