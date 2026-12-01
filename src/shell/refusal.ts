import type { LoaderRefusal } from "../updates/choose.ts";
import { downloadPage, MATTER_SITE } from "../updates/site.ts";

/** Any startup refusal the refusal box formats: a loader refusal, or a coded
 * problem from the server (such as `HOME_RESTORE_FAILED`). */
export type RefusalProblem =
  | LoaderRefusal
  | {
      readonly code?: string;
      readonly message: string;
      readonly guidance?: string;
      readonly format?: number;
      readonly min?: number;
      readonly max?: number;
      readonly snapshot?: string;
    };

/** What Get Matter opens for `problem`, where a newer Matter could help:
 * the download page, with the home's format and the formats this Matter
 * opens in its fragment for a home it can't open; the download page alone for
 * a missing backup, an unreadable migration record or a failed restore; none otherwise. */
function getMatterFor(problem: RefusalProblem): string | undefined {
  if (problem.code === "HOME_FORMAT_MISMATCH")
    return !("snapshot" in problem && problem.snapshot !== undefined) &&
      problem.format !== undefined &&
      problem.min !== undefined &&
      problem.max !== undefined
      ? `${downloadPage(MATTER_SITE)}?home=${problem.format}&opens=${problem.min}-${problem.max}`
      : downloadPage(MATTER_SITE);
  if (problem.code === "HOME_MIGRATION_UNREADABLE" || problem.code === "HOME_RESTORE_FAILED")
    return downloadPage(MATTER_SITE);
  return undefined;
}

/** A refusal Matter can't start past, as its box says it: why, which names
 * the home (and snapshot path on a restore failure), and, where a newer Matter
 * could help, Get Matter, which opens Matter's permanent download page, beside
 * Quit. The loader and the shell both show it, so its title, buttons and words,
 * and the page's address and fragment, are every installed app's for good. */
export function refusalBox(title: string, problem: RefusalProblem) {
  const getMatter = getMatterFor(problem);
  return {
    options: {
      type: "error" as const,
      title,
      message: title,
      detail: problem.guidance ? `${problem.message}\n\n${problem.guidance}` : problem.message,
      buttons: getMatter ? ["Get Matter", "Quit"] : ["Quit"],
      defaultId: 0,
      cancelId: getMatter ? 1 : 0,
    },
    /** What Get Matter, the first button, opens; none when the box has none. */
    getMatter,
  };
}
