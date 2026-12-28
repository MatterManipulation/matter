import { HOME_FORMAT, MIN_HOME_FORMAT } from "../src/home/home-format.ts";
import { openingHome } from "../src/shell/home-opening.ts";

/** The loader's first gate on `home`, as a development run takes it: the app's own code alone. */
export const openingAsBundled = (home: string) =>
  openingHome({
    home,
    bundled: {
      root: "/app",
      version: "2026.11.01.10",
      homeFormat: HOME_FORMAT,
      minHomeFormat: MIN_HOME_FORMAT,
    },
    here: { platform: "linux-x64", electron: 43 },
    keys: undefined,
    log: () => {},
  });
