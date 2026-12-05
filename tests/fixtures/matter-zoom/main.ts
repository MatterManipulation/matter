// Matter's zoom on a real Electron: a page of Matter's scheme that draws one
// `<webview>`, its zoom and its menu Matter's own, persisted in the home's
// `appearance.json`. Each step's zooms are written as one JSON line on stdout.
// Run by matter-zoom-electron.test.ts.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { app, BrowserWindow, Menu, protocol, type WebContents } from "electron";
import { Appearance } from "../../../src/home/appearance.ts";
import { Home } from "../../../src/home/home.ts";
import { HomeFiles } from "../../../src/home/home-files.ts";
import { appMenu, matterZoom, zoomFactorOf } from "../../../src/shell/matter-zoom.ts";

app.setPath("userData", process.env.ZOOM_USER_DATA ?? "");
protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true } },
]);
/** Says the zoom of the page's first frame, read as it is drawn: Electron
 * gives a page its `webPreferences.zoomFactor` only once its navigation has
 * committed, so a script the parser runs first may still read the default 1
 * on a loaded machine, and the first frame is drawn after the zoom arrived. */
const PAGE = `<!doctype html><script>requestAnimationFrame(() => console.log("FIRST_PAINT:" + window.devicePixelRatio))</script><input id="field"><webview id="view" partition="zoom-guest" src="data:text/html,guest"></webview>`;
const rounded = (factor: number) => Math.round(factor * 100) / 100;

void app.whenReady().then(async () => {
  protocol.handle("app", () => new Response(PAGE, { headers: { "content-type": "text/html" } }));
  const home = process.env.ZOOM_HOME ?? "";
  const runtime = ManagedRuntime.make(
    Appearance.layer.pipe(Layer.provide(HomeFiles.layer), Layer.provide(Home.layerTest(home))),
  );
  const current = () => runtime.runPromise(Appearance.use((s) => s.current));
  const initial = (await current()).appearance;
  const zoom = matterZoom();
  const window = new BrowserWindow({
    width: 800,
    height: 600,
    webPreferences: {
      webviewTag: true,
      sandbox: true,
      zoomMode: "isolated",
      zoomFactor: zoomFactorOf(initial.density, initial.zoom),
    },
  });
  let saving: Promise<unknown> = Promise.resolve();
  Menu.setApplicationMenu(
    appMenu((levels) => {
      const changed = zoom.by(window, levels);
      if (!changed) return;
      saving = saving.then(() =>
        runtime.runPromise(
          Appearance.use((s) => s.setZoom(changed.level)).pipe(
            Effect.ensuring(Effect.sync(changed.settled)),
          ),
        ),
      );
    }),
  );
  const { webContents: page } = window;
  let firstPaint = 0;
  /** Its first frame, which may be drawn after the page has loaded. */
  const painted = new Promise<void>((found) =>
    page.on("console-message", ({ message }) => {
      if (firstPaint || !message.startsWith("FIRST_PAINT:")) return;
      firstPaint = Number(message.slice("FIRST_PAINT:".length));
      found();
    }),
  );
  const attached = new Promise<WebContents>((found) =>
    page.once("did-attach-webview", (_event, guest) => {
      guest.once("did-finish-load", () => found(guest));
    }),
  );
  // Before its page has loaded, a look moves no zoom yet.
  zoom.inLook(window, initial.density, initial.zoom);
  await page.loadURL("app://matter/index.html");
  // The page drawn in Matter's, which a load of Matter's replaces.
  let guest = await attached;
  const said = (step: string) =>
    process.stdout.write(
      `${JSON.stringify({
        step,
        page: rounded(page.getZoomFactor()),
        guest: rounded(guest.getZoomFactor()),
        firstPaint: rounded(firstPaint),
      })}\n`,
    );
  /** A key as the person presses it, sent to `to`; a Mac's menu hears none
   * sent this way, so there its item is chosen. */
  const press = async (to: WebContents, key: string) => {
    if (process.platform === "darwin") {
      const items = Menu.getApplicationMenu()?.items.flatMap((each) => each.submenu?.items ?? []);
      items?.find(({ accelerator }) => accelerator === `CmdOrCtrl+${key}`)?.click();
      await saving;
      return;
    }
    const before = [page.getZoomLevel(), guest.getZoomLevel()].join();
    to.sendInputEvent({ type: "keyDown", keyCode: key, modifiers: ["control"] });
    to.sendInputEvent({ type: "keyUp", keyCode: key, modifiers: ["control"] });
    const end = Date.now() + 2000;
    while (Date.now() < end && [page.getZoomLevel(), guest.getZoomLevel()].join() === before)
      await new Promise((resolve) => setTimeout(resolve, 20));
    await saving;
  };
  const setDensity = async (density: "comfortable" | "compact") => {
    await saving;
    const saved = (await current()).appearance;
    await runtime.runPromise(Appearance.use((s) => s.save({ ...saved, density })));
    const next = (await current()).appearance;
    zoom.inLook(window, next.density, next.zoom);
  };

  await painted;
  if (process.env.ZOOM_AGAIN) {
    zoom.inLook(window, initial.density, initial.zoom);
    said("opened again");
    await setDensity("comfortable");
    said("comfortable again");
    await runtime.dispose();
    return app.exit(0);
  }
  zoom.inLook(window, initial.density, initial.zoom);
  said("opened");
  // A page's own zoom, as Browser or the conversation sets it.
  guest.setZoomFactor(2);
  await page.executeJavaScript("document.getElementById('field').focus(); 1");
  await press(page, "Plus");
  said("in, from its own field");
  guest.focus();
  for (const key of ["Plus", "=", "numadd", "-", "numsub", "0", "Plus", "num0", "Plus"]) {
    await press(guest, key);
    said(`${key}, from the guest`);
  }
  await setDensity("comfortable");
  said("a look change");
  const again = new Promise<WebContents>((found) =>
    page.once("did-attach-webview", (_event, next) => {
      next.once("did-finish-load", () => found(next));
    }),
  );
  page.reload();
  guest = await again;
  const reloaded = (await current()).appearance;
  zoom.inLook(window, reloaded.density, reloaded.zoom);
  said("loaded again");
  await setDensity("compact");
  said("compact");
  await press(page, "0");
  said("actual size in compact");
  await press(page, "Plus");
  said("in, in compact");
  await saving;
  // Quit's key asks Electron's quit, whose `before-quit` Matter's main holds
  // to end Matter its own way (`quitOwner`): held here, the fixture goes on.
  // A Mac's menu hears no key sent this way, and Electron runs no native
  // role's item clicked from here: there its item is read, the app menu's
  // own Quit and its key.
  if (process.platform === "darwin") {
    const quit = Menu.getApplicationMenu()
      ?.items.flatMap((each) => each.submenu?.items ?? [])
      .find(({ role }) => role === "quit");
    said(
      quit && /^(CommandOrControl|CmdOrCtrl|Command|Cmd)\+Q$/.test(quit.accelerator ?? "")
        ? "Quit's key asks Quit"
        : "Quit's key asks nothing",
    );
  } else {
    const quitAsked = new Promise<boolean>((asked) => {
      app.once("before-quit", (event) => {
        event.preventDefault();
        asked(true);
      });
      setTimeout(() => asked(false), 2000);
    });
    await page.executeJavaScript("document.getElementById('field').focus(); 1");
    page.sendInputEvent({ type: "keyDown", keyCode: "Q", modifiers: ["control"] });
    page.sendInputEvent({ type: "keyUp", keyCode: "Q", modifiers: ["control"] });
    said((await quitAsked) ? "Quit's key asks Quit" : "Quit's key asks nothing");
  }
  await runtime.dispose();
  app.exit(0);
});
