import { app, BrowserWindow } from "electron";

app.whenReady().then(async () => {
  let code = 0;
  try {
    const window = new BrowserWindow({ show: false, width: 420, height: 900 });
    await window.loadFile(process.argv.at(-1) ?? "");
    const ask = (hand: boolean) => window.webContents.executeJavaScript(`measured(${hand})`);
    const desk = await ask(false);
    window.webContents.debugger.attach("1.3");
    await window.webContents.debugger.sendCommand("Emulation.setTouchEmulationEnabled", {
      enabled: true,
    });
    // A finger on a page as wide as a desk, then on a phone.
    const tablet = await ask(false);
    const hand = await ask(true);
    const coarse = await window.webContents.executeJavaScript(
      'matchMedia("(pointer: coarse)").matches',
    );
    process.stdout.write(`PARTS ${JSON.stringify({ desk, tablet, hand, coarse })}\n`);
  } catch (error) {
    process.stderr.write(`${error}\n`);
    code = 1;
  }
  setTimeout(() => app.exit(code), 50);
});
