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
    // A peek at the desk, then on a phone upright, its chip high and low on the
    // page, on a short page and on its side.
    const peek = async (hand: boolean, width: number, height: number, top: number) => {
      await window.webContents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await ask(hand);
      return window.webContents.executeJavaScript(`peeked(${hand}, ${top})`);
    };
    const peeks = {
      desk: await peek(false, 420, 900, 60),
      high: await peek(true, 402, 874, 60),
      low: await peek(true, 402, 874, 450),
      short: await peek(true, 360, 480, 60),
      side: await peek(true, 800, 360, 60),
    };
    process.stdout.write(`PARTS ${JSON.stringify({ desk, tablet, hand, coarse, peeks })}\n`);
  } catch (error) {
    process.stderr.write(`${error}\n`);
    code = 1;
  }
  setTimeout(() => app.exit(code), 50);
});
