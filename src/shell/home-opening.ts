import { mkdirSync } from "node:fs";
import { homeNotMade } from "../home/home-format.ts";
import { electronDataOf } from "../home/home-path.ts";
import { type ChooseOptions, claim, type HomeRefusal } from "../updates/choose.ts";

export type HomeOpening =
  | { kind: "refused"; problem: HomeRefusal }
  | { kind: "ready"; userData: string };

/** The home, decided before Electron writes anything there, by the rule the
 * loader picks with (`claim`): a home no code here may run on is left
 * untouched, a new one is stamped first, and only then does Electron get the
 * folder it keeps its own files in. */
export function openingHome(options: ChooseOptions): HomeOpening {
  const claimed = claim(options);
  if (claimed.kind === "refused") return claimed;
  const userData = electronDataOf(options.home);
  try {
    mkdirSync(userData, { recursive: true, mode: 0o700 });
  } catch (error) {
    return { kind: "refused", problem: homeNotMade(options.home, error) };
  }
  return { kind: "ready", userData };
}
