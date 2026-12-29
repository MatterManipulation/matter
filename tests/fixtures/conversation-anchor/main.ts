import { drawn } from "../electron-main.ts";

void drawn({ width: 1200, height: 800 }, async (window) => {
  const result = await window.webContents.executeJavaScript("window.proof");
  process.stdout.write(`ANCHOR ${JSON.stringify(result)}\n`);
});
