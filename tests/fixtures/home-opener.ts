// A start of Matter's loader, as far as its first gate, in a process of its
// own: it says "waiting", opens the home its one argument names once the test
// says "go", and says what it decided: "ready", or its refusal's code.
import { HOME_FORMAT, MIN_HOME_FORMAT } from "../../src/home/home-format.ts";
import { openingHome } from "../../src/shell/home-opening.ts";

const home = process.argv[2] ?? "";
process.once("message", () => {
  const opened = openingHome({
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
  process.send?.(opened.kind === "ready" ? "ready" : opened.problem.code, () =>
    process.disconnect(),
  );
});
process.send?.("waiting");
