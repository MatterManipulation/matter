import { app, BrowserWindow } from "electron";

app.whenReady().then(async () => {
  const page = process.argv.at(-1);
  const window = new BrowserWindow({
    show: true,
    width: 360,
    height: 780,
    useContentSize: true,
    frame: false,
    webPreferences: { backgroundThrottling: false },
  });
  const web = window.webContents;
  let code = 0;
  try {
    if (!page?.endsWith("page.html")) throw Error("No fixture page");
    await window.loadFile(page);
    web.debugger.attach("1.3");
    await web.debugger.sendCommand("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 5,
    });
    const scenes = await web.executeJavaScript("window.scenes()");
    const sized: unknown[] = [];
    for (;;) {
      const size = await web.executeJavaScript("window.wants?.shift()");
      if (!size) break;
      const [width, height, , scale] = size;
      // A phone's own scale, which draws a page larger than a screen here holds.
      if (scale)
        await web.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
          width,
          height,
          deviceScaleFactor: scale,
          mobile: true,
        });
      else window.setContentSize(width, height);
      sized.push(await web.executeJavaScript(`window.sized(...${JSON.stringify(size)})`));
    }
    await new Promise<void>((done, fail) =>
      process.stdout.write(`SCENES ${JSON.stringify({ ...scenes, sized })}\n`, (e) =>
        e ? fail(e) : done(),
      ),
    );
  } catch (error) {
    code = 1;
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  } finally {
    window.destroy();
    app.exit(code);
  }
});
