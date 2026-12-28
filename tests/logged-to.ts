import * as Logger from "effect/Logger";

/** Where a test reads what Matter's log would say: each line, into `lines`. */
export const loggedTo = (lines: string[]) =>
  Logger.layer([
    Logger.make(({ message }) => {
      lines.push([message].flat().map(String).join(" "));
    }),
  ]);
