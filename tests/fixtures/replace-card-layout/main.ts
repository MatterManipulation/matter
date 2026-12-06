import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

const SCENES = ["one", "many"];
const SIZES = [
  [320, 640],
  [390, 844],
  [1280, 820],
] as const;

/** The replace card at each size, in each scene: how its "Stays on" row sits. */
async function main() {
  const page = process.argv.at(-1) ?? "";
  app.setPath("userData", join(dirname(page), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  const contents = window.webContents;
  try {
    const scenes = [];
    for (const [width, height] of SIZES) {
      await window.loadFile(page);
      window.setContentSize(width, height);
      await contents.executeJavaScript(`new Promise((done) => {
        const at = () => innerWidth === ${width} && innerHeight === ${height} ? done() : requestAnimationFrame(at);
        at();
      })`);
      for (const scene of SCENES) {
        await contents.executeJavaScript(`window.draw(${JSON.stringify(scene)})`);
        // Past the card's arrival.
        await contents.executeJavaScript("new Promise((done) => setTimeout(done, 700))");
        scenes.push({
          name: `${width}-${scene}`,
          scene,
          keeps: await contents.executeJavaScript(
            `window.KEEPS[${JSON.stringify(scene)}].map(({ title }) => title)`,
          ),
          ...(await contents.executeJavaScript("window.read()")),
        });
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
