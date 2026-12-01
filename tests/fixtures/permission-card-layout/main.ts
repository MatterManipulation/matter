import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

const SCENES = [
  "waiting-one",
  "waiting-long",
  "waiting-long-open",
  "waiting-asks",
  "waiting-two",
  "panel",
  "endings",
];
const SIZES = [
  [320, 640],
  [390, 844],
  [1280, 820],
] as const;

/** Matter's card turning an action on, in each scene at each size and in each
 * theme the pages were written in: how it sits, and a picture of each. */
async function main() {
  const [shots, ...pages] = process.argv.slice(-3);
  app.setPath("userData", join(dirname(pages[0] ?? ""), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  const page = window.webContents;
  try {
    const scenes = [];
    for (const [file, theme] of pages.map((each, at) => [each, at ? "light" : "dark"] as const))
      for (const [width, height] of SIZES) {
        await window.loadFile(file);
        window.setContentSize(width, height);
        await page.executeJavaScript(`new Promise((done) => {
          const at = () => innerWidth === ${width} && innerHeight === ${height} ? done() : requestAnimationFrame(at);
          at();
        })`);
        for (const scene of SCENES) {
          await page.executeJavaScript(`window.draw(${JSON.stringify(scene)})`);
          // Past the card's arrival and its answers' hold.
          await page.executeJavaScript("new Promise((done) => setTimeout(done, 700))");
          const name = `${theme}-${width}-${scene}`;
          scenes.push({ name, scene, width, ...(await page.executeJavaScript("window.read()")) });
          if (shots) writeFileSync(join(shots, `${name}.png`), (await page.capturePage()).toPNG());
        }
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
