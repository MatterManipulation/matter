import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

const MEASURE = `(() => {
  const height = window.innerHeight;
  const subagents = document.querySelector(".conversation-now")?.getBoundingClientRect();
  const box = document.querySelector(".conversation-composer").getBoundingClientRect();
  const send = document.querySelector(".conversation-send");
  const sendBox = send.getBoundingClientRect();
  const at = document.elementFromPoint(
    sendBox.left + sendBox.width / 2,
    sendBox.top + sendBox.height / 2,
  );
  return {
    subagents: subagents ? Math.round(subagents.height) : 0,
    boxHeight: Math.round(box.height),
    sendHeight: Math.round(sendBox.height),
    sendInside: sendBox.top >= 0 && sendBox.bottom <= height + 0.5,
    sendHit: sendBox.height > 0 && send.contains(at),
  };
})()`;

async function main() {
  const file = process.argv.at(-1) ?? "";
  app.setPath("userData", join(dirname(file), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 800,
    height: 360,
    useContentSize: true,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  const page = window.webContents;
  try {
    await window.loadFile(file);
    page.debugger.attach("1.3");
    await page.debugger.sendCommand("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 5,
    });
    await page.insertCSS("* { animation: none !important; transition: none !important; }");
    const frame = () => page.executeJavaScript("new Promise(requestAnimationFrame)");
    const settle = async () => {
      await frame();
      await frame();
      return page.executeJavaScript(MEASURE);
    };
    const landscape = await settle();
    await page.executeJavaScript(
      `document.querySelector(".conversation-composer textarea").focus()`,
    );
    const landscapeFocused = await settle();
    window.setContentSize(800, 180);
    const keyboard180 = await settle();
    window.setContentSize(800, 150);
    const keyboard150 = await settle();
    window.setContentSize(360, 780);
    const portraitFocused = await settle();
    process.stdout.write(
      `LAYOUT ${JSON.stringify({
        landscape,
        landscapeFocused,
        keyboard180,
        keyboard150,
        portraitFocused,
      })}\n`,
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
