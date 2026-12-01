import { app, BrowserWindow } from "electron";

app.whenReady().then(async () => {
  const page = process.argv.at(-1) ?? "";
  const window = new BrowserWindow({
    show: true,
    width: 900,
    height: 700,
    useContentSize: true,
    frame: false,
    webPreferences: { backgroundThrottling: false },
  });
  const web = window.webContents;
  const run = (code: string) => web.executeJavaScript(`Promise.resolve(${code})`);
  let code = 0;
  try {
    await window.loadFile(page);
    const desktop: Record<string, unknown> = {};
    for (const [name, width, view] of [
      ["wide", 860, "notes"],
      ["narrow", 240, "notes"],
      ["starter", 240, "starter"],
    ] as const) {
      await run(`window.scene({ view: "${view}", width: ${width}, compact: false })`);
      desktop[name] = await run("window.read()");
    }
    await run('window.scene({ view: "notes", width: 860, compact: false })');
    await run('window.press("Publish")');
    const failed = (await run("window.read()")) as { page: string };
    web.debugger.attach("1.3");
    await web.debugger.sendCommand("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 5,
    });
    const compact: Record<string, unknown> = {};
    for (const [width, height] of [
      [320, 640],
      [412, 915],
    ] as const) {
      window.setContentSize(width, height);
      await run(`window.atSize(${width}, ${height})`);
      await run(`window.scene({ view: "notes", width: ${width}, compact: true, waits: false })`);
      const off = await run("window.read()");
      await run(`window.scene({ view: "notes", width: ${width}, compact: true })`);
      const rest = await run("window.read()");
      await run('window.press("More for Notes")');
      const sheet = await run("window.read()");
      await run('window.press("Open in")');
      const opening = await run("window.read()");
      await run('window.until("Terminal")');
      const opened = await run("window.read()");
      await run(`window.scene({ view: "starter", width: ${width}, compact: true })`);
      await run('window.press("More for Notes")');
      compact[width] = { off, rest, sheet, opening, opened, starter: await run("window.read()") };
    }
    await new Promise<void>((done, fail) =>
      process.stdout.write(`ACTS ${JSON.stringify({ desktop, failed, compact })}\n`, (e) =>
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
