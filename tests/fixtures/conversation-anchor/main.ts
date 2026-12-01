import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

async function main() {
  const file = process.argv.at(-1) ?? "";
  app.setPath("userData", join(dirname(file), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 1200,
    height: 800,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  try {
    await window.loadFile(file);
    const result = await window.webContents.executeJavaScript("window.proof");
    process.stdout.write(`ANCHOR ${JSON.stringify(result)}\n`);
    window.destroy();
    app.exit(0);
  } catch (error) {
    process.stderr.write(String(error));
    window.destroy();
    app.exit(1);
  }
}
void main();
