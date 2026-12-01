// The app's `main`, and the one code of Matter's that never updates: it picks
// the code to run (the newest of the app's own and the downloaded versions
// that check with the release keys), and runs it. Only this file and what it
// imports carry the release keys, so a downloaded version can't change which
// keys the next one is checked with. Everything here runs before Electron is
// ready, so it is all at once: nothing async may stand between it and
// Matter's main.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Schema from "effect/Schema";
import { app } from "electron";
import { HOME_FORMAT, MIN_HOME_FORMAT } from "../home/home-format.ts";
import { matterHome } from "../home/home-path.ts";
import { writeMatterLineSync } from "../home/matter-log-line.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { failureAccount } from "../sdk/errors.ts";
import { entryOf } from "../updates/app-folder.ts";
import {
  type ChooseOptions,
  type Chosen,
  choose,
  markGoodStart,
  ownVersion,
  uncountStart,
} from "../updates/choose.ts";
import { LOADER_VERSION } from "../updates/eligible.ts";
import { setLoader } from "../updates/loader.ts";
import { type ReleaseKeys, verifyManifest } from "../updates/manifest.ts";
import { RELEASE_KEYS } from "../updates/release-keys.ts";
import { startWatch } from "../updates/start-watch.ts";
import { desktopNameFor } from "./app-id.ts";
import { refusedThenQuit } from "./failure-box.ts";
import { openingHome } from "./home-opening.ts";

class UpdatesNotTaken extends matterFailure<UpdatesNotTaken>()("UPDATE_UNTRUSTED", {
  fields: { report: Schema.String },
  message: "This Matter takes no updates",
}) {}

// Unpackaged Linux runs would otherwise inherit package.json's installed desktopName
// for their window class, Wayland app_id, and LauncherEntry badge.
if (process.platform === "linux" && !app.isPackaged)
  app.setDesktopName(desktopNameFor(app.isPackaged));
const home = matterHome(app.isPackaged);
const log = (line: string, detail?: string) => {
  console.error(`[matter] ${line}`);
  try {
    writeMatterLineSync(home, line, detail);
  } catch {
    // stderr has it.
  }
};

function boot() {
  const bundledRoot = app.getAppPath();
  const electron = Number(process.versions.electron?.split(".")[0]);
  // Only a packaged app switches: a development run and `electron .` run the
  // checkout they were started from.
  // An app built while any trusted key was missing takes no update: none
  // ships so (`pnpm package`), and a set with a key missing isn't the set.
  // A test build trusts its throwaway keys, and only those.
  const list: ReleaseKeys =
    typeof __MATTER_TEST_RELEASE_KEYS__ === "string" && __MATTER_TEST_RELEASE_KEYS__ !== ""
      ? JSON.parse(__MATTER_TEST_RELEASE_KEYS__)
      : RELEASE_KEYS;
  const trusted = Object.values(list);
  const keys =
    app.isPackaged && trusted.length > 0 && trusted.every((key) => key !== null) ? list : undefined;
  const switches = keys !== undefined;
  const options: ChooseOptions = {
    home,
    bundled: {
      root: bundledRoot,
      version: ownVersion(bundledRoot, app.isPackaged, new Date()),
      homeFormat: HOME_FORMAT,
      minHomeFormat: MIN_HOME_FORMAT,
    },
    here: { platform: `${process.platform}-${process.arch}`, electron },
    keys,
    log,
  };
  // Nothing is logged to a home that may yet be refused: the pick after the
  // lock, by the same rule, says it.
  const opening = openingHome({ ...options, log: () => {} });
  if (opening.kind === "refused") {
    // Even Electron's lock and logs stay out of a refused home.
    const temporary = mkdtempSync(join(tmpdir(), "matter-refused-"));
    app.setPath("userData", temporary);
    app.on("quit", () => {
      try {
        rmSync(temporary, { recursive: true, force: true });
      } catch {
        // Windows may still hold Electron's files as the process ends.
      }
    });
    // Said on stderr, as nothing is written to a refused home, then in the
    // box a failed start uses: answered, Matter quits; a quit asked meanwhile
    // ends it with the box open.
    void app.whenReady().then(() => {
      console.error(`[matter] Matter couldn't start: ${failureAccount(opening.problem)}`);
      return refusedThenQuit("Matter couldn't start", opening.problem, (line) =>
        console.error(`[matter] ${line}`),
      );
    });
    return;
  }
  // One Matter to a home before a version's start is counted.
  const { userData } = opening;
  app.setPath("userData", userData);
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  const chosen: Chosen = choose(options);
  if (chosen.kind === "refused") {
    // Electron's bookkeeping may already have changed. The refusal speaks
    // only for the person's conversations and settings.
    const { problem } = chosen;
    log(`Matter could not start: ${failureAccount(problem)}`);
    void app.whenReady().then(() => refusedThenQuit("Matter couldn't start", problem, log));
    return;
  }
  const { trying } = chosen;
  // How this start ends, while the version it runs is still being tried.
  const watch = trying
    ? startWatch({
        version: trying,
        uncount: () => uncountStart(home, trying),
        relaunch: () => app.relaunch(),
        log,
      })
    : undefined;

  setLoader({
    root: chosen.root,
    version: chosen.run.version,
    electron,
    loaderVersion: LOADER_VERSION,
    updates: switches,
    verify(text) {
      if (!keys)
        throw new UpdatesNotTaken({ report: "The app was built without its release keys" });
      return verifyManifest(text, keys);
    },
    trying: trying !== undefined,
    started: () => markGoodStart(home, trying, log, () => watch?.started()),
    failed: () => watch?.failed(),
  });

  // Electron's process.exit and app.exit end the process with no event to
  // hear, so they are wrapped; a quit is heard. A quit the person or the
  // system asks for comes with before-quit, or, at a Windows logout or
  // shutdown, which have none, with a window's session-end. A crash is heard
  // by nothing: the next open counts it.
  if (watch) {
    app.on("before-quit", () => watch.asked());
    app.on("browser-window-created", (_event, window) =>
      window.on("session-end", () => watch.asked()),
    );
    const exitProcess = process.exit.bind(process);
    process.exit = ((code?: number) => {
      watch.ended(`it exited with ${code ?? 0}`);
      return exitProcess(code);
    }) as typeof process.exit;
    const exitApp = app.exit.bind(app);
    app.exit = (code?: number) => {
      watch.ended(`it exited with ${code ?? 0}`);
      exitApp(code);
    };
    app.on("quit", () => watch.ended("it quit"));
  }

  try {
    require(entryOf(chosen.root));
  } catch (error) {
    if (!trying) throw error;
    watch?.failed();
    log(
      `Matter ${trying} failed as it started`,
      error instanceof Error ? error.stack : String(error),
    );
    app.exit(1);
  }
}

boot();
