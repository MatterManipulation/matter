import { writeFile } from "node:fs/promises";
import { app, BrowserWindow } from "electron";

// The page at a size: the head's More opened over the window's sheet, where a
// hit lands on each of its items, then a real press on About and what is
// left. A shot of the menu, given a path.
app.whenReady().then(async () => {
  const [page, width, height, shot] = process.argv.slice(-4);
  const window = new BrowserWindow({
    show: true,
    width: Number(width),
    height: Number(height),
    useContentSize: true,
    frame: false,
    webPreferences: { backgroundThrottling: false },
  });
  const web = window.webContents;
  web.on("console-message", ({ level, message }) => {
    if (level === "error") process.stderr.write(`Renderer: ${message}\n`);
  });
  const run = <T>(code: string) => web.executeJavaScript(code) as Promise<T>;
  let code = 0;
  try {
    if (!page?.endsWith("page.html")) throw Error("No fixture page");
    await window.loadFile(page);
    const items =
      await run<{ label: string; x: number; y: number; hitsItem: boolean }[]>("window.opened()");
    if (shot && shot !== "-") await writeFile(shot, (await web.capturePage()).toPNG());
    const about = items.find((item) => item.label?.startsWith("About"));
    if (about) {
      for (const type of ["mouseDown", "mouseUp"] as const)
        web.sendInputEvent({ type, x: about.x, y: about.y, button: "left", clickCount: 1 });
    }
    const after = await run<unknown>("window.after()");
    await new Promise<void>((done, fail) =>
      process.stdout.write(`SHEET ${JSON.stringify({ items, after })}\n`, (e) =>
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
