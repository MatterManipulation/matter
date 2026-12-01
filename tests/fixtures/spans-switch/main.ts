import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

// Each frame the window painted while `act` ran, as images, and what the page
// says each frame showed.
app.whenReady().then(async () => {
  const window = new BrowserWindow({
    show: true,
    width: 1200,
    height: 800,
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
    const page = process.argv.at(-1);
    if (!page?.endsWith("page.html")) throw Error("No fixture page");
    const film = process.env.SPANS_FILM ?? dirname(page);
    await window.loadFile(page);
    await run("window.ready()");
    const result: Record<string, { frames: unknown[]; images: string[] }> = {};
    for (const [act, row] of [
      ["there", "Studio item 3"],
      ["back", "Mac item 3"],
    ] as const) {
      const images: Buffer[] = [];
      web.beginFrameSubscription(false, (image) => {
        if (images.length < 24) images.push(image.toPNG());
      });
      const frames = await run<unknown[]>(`window.around(${JSON.stringify(row)}, 30)`);
      web.endFrameSubscription();
      const names: string[] = [];
      for (const [at, image] of images.entries()) {
        const name = join(film, `${act}-${String(at).padStart(2, "0")}.png`);
        await writeFile(name, image);
        names.push(name);
      }
      result[act] = { frames, images: names };
    }
    await new Promise<void>((done, fail) =>
      process.stdout.write(`SWITCH ${JSON.stringify(result)}\n`, (e) => (e ? fail(e) : done())),
    );
  } catch (error) {
    code = 1;
    await new Promise<void>((done, fail) =>
      process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`, (e) =>
        e ? fail(e) : done(),
      ),
    );
  } finally {
    window.destroy();
    app.exit(code);
  }
});
