import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

/** The box, its field, Send or Stop and its other controls, as drawn now:
 * their heights, whether every control lies whole inside the box, and how
 * far the controls' row is under the field. */
const MEASURE = `(() => {
  const at = (selector) => document.querySelector(selector)?.getBoundingClientRect();
  const box = at('.conversation-composer');
  const field = at('.conversation-composer textarea');
  const bar = at('.conversation-composer-bar');
  const controls = [...document.querySelectorAll('.conversation-composer button')]
    .map((button) => button.getBoundingClientRect());
  return {
    box: Math.round(box.height),
    field: Math.round(field.height),
    between: Math.round(bar.top - field.bottom),
    act: Math.round((at('.conversation-send') ?? at('.conversation-stop')).height),
    inside: controls.every((each) =>
      each.left >= box.left && each.right <= box.right && each.top >= box.top && each.bottom <= box.bottom),
    subagentsAbove: at('.conversation-now').bottom <= box.top + 0.5,
  };
})()`;

async function main() {
  const file = process.argv.at(-1) ?? "";
  app.setPath("userData", join(dirname(file), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 461,
    height: 640,
    useContentSize: true,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  const page = window.webContents;
  try {
    await window.loadFile(file);
    await page.insertCSS("* { animation: none !important; transition: none !important; }");
    const drawn = async (scene: object) => {
      await page.executeJavaScript(`window.draw(${JSON.stringify(scene)})`);
      for (let at = 0; at < 2; at += 1)
        await page.executeJavaScript("new Promise(requestAnimationFrame)");
      return page.executeJavaScript(MEASURE);
    };
    const rest = await drawn({});
    const running = await drawn({ running: true });
    const file1 = await drawn({ files: 1 });
    const two = await drawn({ lines: 2 });
    const long = await drawn({ lines: 30 });
    const compact = await drawn({ compact: true });
    page.debugger.attach("1.3");
    await page.debugger.sendCommand("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 5,
    });
    const finger = await drawn({});
    process.stdout.write(
      `BOX ${JSON.stringify({ rest, running, file: file1, two, long, compact, finger })}\n`,
    );
  } catch (error) {
    process.stderr.write(String(error));
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
void main();
