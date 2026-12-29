import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

/** Draws the page this process was given in a window of `size` and hands both
 * to `measure`: a failure is said on stderr and ends the process with 1. */
export async function drawn(
  size: { width: number; height: number; useContentSize?: boolean },
  measure: (window: BrowserWindow, file: string) => Promise<void>,
) {
  const file = process.argv.at(-1) ?? "";
  app.setPath("userData", join(dirname(file), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    ...size,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  // Before the page loads: one that breaks as it does says why.
  window.webContents.on("console-message", (event) => {
    process.stderr.write(`${event.message}\n`);
  });
  try {
    await window.loadFile(file);
    await measure(window, file);
  } catch (error) {
    process.stderr.write(String(error));
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
