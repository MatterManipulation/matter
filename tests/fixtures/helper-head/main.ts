import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

async function main() {
  const file = process.argv.at(-1) ?? "";
  app.setPath("userData", join(dirname(file), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({ width: 1000, height: 600, webPreferences: { sandbox: true } });
  try {
    await window.loadFile(file);
    const heads = [];
    for (const width of [800, 360, 200])
      heads.push(await window.webContents.executeJavaScript(`window.draw(${width})`));
    // A real press on its words, then Escape.
    const web = window.webContents;
    await web.executeJavaScript("window.draw(800)");
    const at = (await web.executeJavaScript("window.words()")) as { x: number; y: number };
    for (const type of ["mouseDown", "mouseUp"] as const)
      web.sendInputEvent({ type, ...at, button: "left", clickCount: 1 });
    for (const type of ["keyDown", "keyUp"] as const)
      web.sendInputEvent({ type, keyCode: "Escape" });
    const back = await web.executeJavaScript("window.wentBack()");
    process.stdout.write(`HEADS ${JSON.stringify({ heads, back })}\n`);
  } catch (error) {
    process.stderr.write(String(error));
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
void main();
