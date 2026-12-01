import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

/** Restart's sheet that updates several computers, in its three states,
 * dark and light, wide and at a phone's width: what each reads, and a shot
 * of each where a folder for them is given. */
async function main() {
  const [file = "", themes = "", shots = ""] = process.argv.slice(-3);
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
    const looks = JSON.parse(themes) as Record<string, string>;
    const scenes = [];
    for (const width of [1440, 360])
      for (const [look, theme] of Object.entries(looks))
        for (const state of ["read", "after", "refused"]) {
          window.setContentSize(width, 820);
          await page.executeJavaScript(`new Promise((done) => {
            const at = () => innerWidth === ${width} ? done() : requestAnimationFrame(at);
            at();
          })`);
          await page.executeJavaScript(
            `window.draw(${JSON.stringify(state)}, ${JSON.stringify(theme)})`,
          );
          await page.executeJavaScript("new Promise(requestAnimationFrame)");
          await page.executeJavaScript("new Promise(requestAnimationFrame)");
          scenes.push({ width, look, state, ...(await page.executeJavaScript("window.read()")) });
          if (shots !== "-")
            writeFileSync(
              join(shots, `${state}-${look}-${width}.png`),
              (await page.capturePage()).toPNG(),
            );
        }
    process.stdout.write(`SHEET ${JSON.stringify(scenes)}\n`);
  } catch (error) {
    process.stderr.write(String(error));
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
void main();
