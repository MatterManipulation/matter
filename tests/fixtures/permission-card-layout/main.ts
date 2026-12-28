import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { drawn } from "../electron-main.ts";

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
void drawn({ width: 1280, height: 820 }, async (window) => {
  const [shots, ...pages] = process.argv.slice(-3);
  const page = window.webContents;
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
});
