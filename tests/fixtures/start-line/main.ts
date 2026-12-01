import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

// Where each start line's words are: their box's top and middle, and their size.
const MEASURE = `(() => {
  const line = document.querySelector(".matter-startup, [data-tone='loading']");
  const words = document.createRange();
  words.selectNodeContents(line.firstChild);
  const r = words.getBoundingClientRect();
  return {
    top: Math.round(r.top),
    middle: Math.round(r.left + r.width / 2),
    size: getComputedStyle(line).fontSize,
  };
})()`;

async function main() {
  const folder = dirname(process.argv.at(-1) ?? "");
  app.setPath("userData", join(folder, "profile"));
  await app.whenReady();
  const window = new BrowserWindow({ width: 360, height: 780, useContentSize: true, show: true });
  try {
    const at: Record<string, unknown> = {};
    const measure = async (page: string) => {
      await window.loadURL(`file://${join(folder, page)}`);
      await window.webContents.executeJavaScript("new Promise(requestAnimationFrame)");
      return window.webContents.executeJavaScript(MEASURE);
    };
    for (const [name, page] of [
      ["html", "startup.html"],
      ["frame", "page.html?frame"],
      ["agent", "page.html?agent"],
    ] as const)
      at[name] = await measure(page);
    // A desktop's window, wide: its lines keep the desktop's size.
    window.setContentSize(1280, 800);
    at.wide = { html: await measure("startup.html"), agent: await measure("page.html?agent") };
    process.stdout.write(`LINES ${JSON.stringify(at)}\n`);
  } catch (error) {
    process.stderr.write(`${String(error)}\n`);
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
void main();
