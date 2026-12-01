import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

/** The card under the mark for another computer's ask, at a wide window and
 * a phone's width, its computer with a short name and a long one. */
async function main() {
  const file = process.argv.at(-1) ?? "";
  app.setPath("userData", join(dirname(file), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  const page = window.webContents;
  try {
    await window.loadFile(file);
    const scenes = [];
    for (const [width, on, asks] of [
      [1440, "studio", 1],
      [1440, "Studio MacBook Pro in the back room", 1],
      [360, "studio", 1],
      [360, "Studio MacBook Pro", 1],
      [360, "Studio MacBook Pro in the back room", 1],
      [360, "Studio MacBook Pro in the back room", 2],
    ] as const) {
      window.setContentSize(width, 800);
      await page.executeJavaScript(`new Promise((done) => {
          const at = () => innerWidth === ${width} ? done() : requestAnimationFrame(at);
          at();
        })`);
      await page.executeJavaScript(`window.draw(${JSON.stringify(on)}, ${asks})`);
      await page.executeJavaScript("new Promise(requestAnimationFrame)");
      scenes.push({
        width,
        computer: on,
        asks,
        ...(await page.executeJavaScript("window.read()")),
      });
    }
    process.stdout.write(`CARD ${JSON.stringify(scenes)}\n`);
  } catch (error) {
    process.stderr.write(String(error));
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
void main();
