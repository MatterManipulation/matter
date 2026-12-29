import { drawn } from "../electron-main.ts";

const SCENES = [
  "waiting-one",
  "waiting-long",
  "waiting-long-open",
  "waiting-asks",
  "waiting-two",
  "panel",
];
const SIZES = [
  [320, 640],
  [390, 844],
  [1280, 820],
] as const;

/** Matter's card turning an action on, in each scene at each size: how it sits. */
void drawn({ width: 1280, height: 820 }, async (window, file) => {
  const page = window.webContents;
  const scenes = [];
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
      await page.executeJavaScript("window.ready()");
      const name = `${width}-${scene}`;
      scenes.push({ name, scene, width, ...(await page.executeJavaScript("window.read()")) });
    }
  }
  process.stdout.write(`CARD ${JSON.stringify(scenes)}\n`);
});
