/**
 * How a start of a version still being tried ends, as the loader hears it.
 * The try was counted as it began. An end nothing asked for before the good
 * start (an exit, a quit after Matter's own failure to start) keeps it
 * counted and opens Matter again, which tries once more or, its tries spent,
 * runs the version before. A quit the person or the system asked for (Quit,
 * the last window closed, logout or shutdown) isn't a try: it is taken back,
 * and nothing opens. After the good start nothing here acts. A second launch
 * never gets this far: the loader hands it over before it picks.
 */
export function startWatch(effects: {
  /** Takes this start's try back. */
  uncount(): void;
  /** Opens Matter again once this process ends. */
  relaunch(): void;
  log(line: string): void;
  version: string;
}) {
  let state: "starting" | "started" | "failed" | "asked" | "relaunched" = "starting";
  const takeBack = (why: string) => {
    if (state !== "starting") return;
    state = "asked";
    try {
      effects.uncount();
    } catch (error) {
      // It stays counted: one more try than happened, of two.
      effects.log(
        `Matter ${effects.version} ${why}, and taking back its try failed: ${String(error)}`,
      );
    }
  };
  return {
    /** Its window loaded and its quarks are loading. */
    started() {
      if (state === "starting" || state === "failed") state = "started";
    },
    /** Matter's own start failed, however it then quits: that counts. */
    failed() {
      if (state === "starting") state = "failed";
    },
    /** The person or the system asked Matter to quit. */
    asked() {
      takeBack("was quit as it started");
    },
    /** The process is ending, `how`. */
    ended(how: string) {
      if (state !== "starting" && state !== "failed") return;
      state = "relaunched";
      effects.log(
        `Matter ${effects.version} stopped before it started (${how}), so Matter opens again`,
      );
      effects.relaunch();
    },
  };
}
