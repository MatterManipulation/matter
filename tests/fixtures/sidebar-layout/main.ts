import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

/** A window with a sidebar opened at a phone's width, then the window
 * widened: each frame's sidebar width, from the first, and whether anything
 * of the layout moved. */
async function main() {
  const file = process.argv.at(-1) ?? "";
  app.setPath("userData", join(dirname(file), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 360,
    height: 640,
    useContentSize: true,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  try {
    await window.loadFile(file);
    // Twelve frames from the moment it is asked to happen.
    const watch = (start: string) =>
      window.webContents.executeJavaScript(`new Promise((done) => {
        ${start};
        const seen = [];
        const look = () => {
          const layout = document.querySelector(".matter-sidebar-layout");
          const sidebar = document.querySelector(".matter-sidebar");
          seen.push({
            sidebar: Math.round(sidebar.getBoundingClientRect().width),
            moving: layout.getAnimations({ subtree: true }).length,
          });
          if (seen.length < 12) requestAnimationFrame(look);
          else done(seen);
        };
        requestAnimationFrame(look);
      })`);
    const opened = await watch("open()");
    // Wide enough for it beside the page, it eases open there: its easing
    // seen to start, then its end awaited, whatever the display's rate.
    window.setContentSize(900, 640);
    const widened = await window.webContents.executeJavaScript(`new Promise((done) => {
      const layout = document.querySelector(".matter-sidebar-layout");
      const width = () => Math.round(document.querySelector(".matter-sidebar").getBoundingClientRect().width);
      let left = 300;
      const look = () => {
        const moving = layout.getAnimations({ subtree: true });
        if (moving.length)
          return Promise.all(moving.map((each) => each.finished)).then(() =>
            done({ eased: true, sidebar: width() }));
        if (--left > 0) requestAnimationFrame(look);
        else done({ eased: false, sidebar: width() });
      };
      requestAnimationFrame(look);
    })`);
    process.stdout.write(`SIDEBAR ${JSON.stringify({ opened, widened })}\n`);
  } catch (error) {
    process.stderr.write(String(error));
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
void main();
