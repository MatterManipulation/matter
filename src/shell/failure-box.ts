import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, dialog, shell } from "electron";
import { failureAccount } from "../sdk/errors.ts";
import type { LoaderRefusal } from "../updates/choose.ts";
import { type RefusalProblem, refusalBox } from "./refusal.ts";

/**
 * The box that says why Matter couldn't start, answered once the person
 * closes it. It never holds Matter: Electron's error box is modal and blocks
 * main until it is answered, so nobody at the screen kept Matter running
 * against any quit; this one leaves main free, and a quit asked meanwhile
 * (a closed window, the system's SIGTERM) ends Matter, box and all.
 */
export const failureBox = (title: string, message: string): Promise<void> =>
  dialog.showMessageBox({ type: "error", title, message: title, detail: message }).then(() => {});

/**
 * Shows `refusalBox` for `problem`, opening `getMatter` if the person chooses
 * Get Matter. Does not quit on its own (used by `failedStart`, which quits
 * only if a quit isn't already under way).
 */
export const refusalDialog = (
  title: string,
  problem: RefusalProblem,
  log: (line: string) => void,
): Promise<void> => {
  const { options, getMatter } = refusalBox(title, problem);
  return dialog
    .showMessageBox(options)
    .then(({ response }) =>
      getMatter && response === 0 ? shell.openExternal(getMatter) : undefined,
    )
    .catch((error: unknown) =>
      log(`The box saying "${title}" couldn't show, or its page open: ${failureAccount(error)}`),
    );
};

/**
 * A refusal Matter can't start past, said in the box, with Get Matter, which
 * opens the download page, where a newer Matter could help; Matter quits
 * once it is answered. A box or a page
 * that couldn't show is said where the refusal's own line is (`log`), and
 * Matter quits all the same.
 */
export const refusedThenQuit = (
  title: string,
  problem: LoaderRefusal,
  log: (line: string) => void,
): Promise<void> => refusalDialog(title, problem, log).then(() => app.quit());

/**
 * A home Matter refused: its refusal in the box, then a quit. Nothing is
 * written to that home, so Electron's files, its lock and logs among them, go
 * to a folder of their own, removed as Matter quits, and the refusal is said
 * on stderr. Answers that folder.
 */
export const refuseHome = (problem: LoaderRefusal): string => {
  const temporary = mkdtempSync(join(tmpdir(), "matter-refused-"));
  app.setPath("userData", temporary);
  app.on("quit", () => {
    try {
      rmSync(temporary, { recursive: true, force: true });
    } catch {
      // Windows may still hold Electron's files as the process ends.
    }
  });
  void app.whenReady().then(() => {
    console.error(`[matter] Matter couldn't start: ${failureAccount(problem)}`);
    return refusedThenQuit("Matter couldn't start", problem, (line) =>
      console.error(`[matter] ${line}`),
    );
  });
  return temporary;
};
