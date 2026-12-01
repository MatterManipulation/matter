import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

/** The Subagents line over the box on a computer's page, folded, then the list
 * it opens: its place on the box, and its rows' width against the list's own,
 * which scrolls only down, with its ended ones open too. */
async function main() {
  app.setPath("userData", join(dirname(process.argv.at(-1) ?? ""), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 1100,
    height: 800,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  window.webContents.on("console-message", (event) => {
    process.stderr.write(`${event.message}\n`);
  });
  try {
    await window.loadFile(process.argv.at(-1) ?? "");
    const page = window.webContents;
    await page.insertCSS("* { animation: none !important; transition: none !important; }");
    const frame = () => page.executeJavaScript("new Promise(requestAnimationFrame)");
    await frame();
    const measure = () =>
      page.executeJavaScript(`{
        const list = document.querySelector('section[aria-label="Subagent list"]');
        if (!list) throw new Error('No open Subagent list');
        const { scrollWidth, clientWidth, scrollHeight, clientHeight } = list;
        ({ scrollWidth, clientWidth, scrollHeight, clientHeight });
      }`);
    const strip = () =>
      page.executeJavaScript(`{
        const read = (selector) => {
          const element = document.querySelector(selector);
          if (!element) return undefined;
          const { left, right, top, bottom, height } = element.getBoundingClientRect();
          const { backgroundColor, borderLeftColor, borderTopWidth } = getComputedStyle(element);
          return { left, right, top, bottom, height, ground: backgroundColor, line: borderLeftColor, border: borderTopWidth };
        };
        ({ card: read(".conversation-now-subagents"), row: read(".conversation-now-line"), box: read(".conversation-composer") });
      }`);
    /** A real press at the line's middle. */
    const press = async () => {
      const { row } = await strip();
      const at = {
        x: Math.round((row.left + row.right) / 2),
        y: Math.round((row.top + row.bottom) / 2),
      };
      for (const type of ["mouseDown", "mouseUp"] as const)
        page.sendInputEvent({ type, ...at, button: "left", clickCount: 1 });
      await frame();
      await frame();
    };
    const folded = await strip();
    await press();
    const opened = await strip();
    const running = await measure();
    await page.executeJavaScript(
      `document.querySelector('button[aria-label="Ended subagents"]').click()`,
    );
    await frame();
    const endedOpen = await measure();
    await press();
    const foldedAgain = await strip();
    process.stdout.write(
      `LAYOUT ${JSON.stringify({ folded, opened, foldedAgain, running, endedOpen })}\n`,
    );
  } catch (error) {
    process.stderr.write(`${String(error)}\n`);
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
void main();
