import { drawn } from "../electron-main.ts";

const SCENES = ["one", "many"];
const SIZES = [
  [320, 640],
  [390, 844],
  [1280, 820],
] as const;

/** The replace card at each size, in each scene: how its "Stays on" row sits. */
void drawn({ width: 1280, height: 820 }, async (window, page) => {
  const contents = window.webContents;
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
});
