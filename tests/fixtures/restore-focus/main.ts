import { app, BrowserWindow, type WebContents, webContents } from "electron";

app.whenReady().then(async () => {
  const window = new BrowserWindow({
    show: true,
    width: 1440,
    height: 900,
    frame: false,
    webPreferences: { backgroundThrottling: false, webviewTag: true },
  });
  const web = window.webContents;
  web.on("console-message", ({ level, message }) => {
    if (level === "error") process.stderr.write(`Renderer: ${message}\n`);
  });
  const run = <T>(code: string) => web.executeJavaScript(code) as Promise<T>;
  const painted = () =>
    new Promise<void>((done) => {
      web.beginFrameSubscription(true, () => {
        web.endFrameSubscription();
        done();
      });
      web.invalidate();
    });
  const read = async () => {
    await painted();
    return run("window.read()");
  };
  const press = async (name: string) => {
    await painted();
    const point = await run<{ x: number; y: number; hit: boolean }>(
      `window.point(${JSON.stringify(name)})`,
    );
    if (!point.hit) throw Error(`Covered field: ${name}`);
    await run('window.arm("pointerup")');
    web.sendInputEvent({ type: "mouseMove", x: point.x, y: point.y });
    web.sendInputEvent({
      type: "mouseDown",
      x: point.x,
      y: point.y,
      button: "left",
      clickCount: 1,
    });
    web.sendInputEvent({ type: "mouseUp", x: point.x, y: point.y, button: "left", clickCount: 1 });
    return run("window.heard()");
  };
  let code = 0;
  try {
    const page = process.argv.at(-1);
    if (!page?.endsWith("page.html")) throw Error("No fixture page");
    await window.loadFile(page);
    const mounts = [];
    for (const mode of ["effect", "auto"]) {
      await run(`window.start("${mode}")`);
      const before = await read();
      await run("window.mountLate()");
      const restored = await read();
      const trusted = await press("Late field");
      const pressed = await read();
      await run("window.takeName()");
      mounts.push({ mode, before, restored, trusted, pressed, afterward: await read() });
    }
    await run('window.start("auto")');
    await run('window.arm("keyup")');
    web.sendInputEvent({ type: "keyDown", keyCode: "ArrowRight" });
    web.sendInputEvent({ type: "keyUp", keyCode: "ArrowRight" });
    const key = await run("window.heard()");
    await run("window.mountLate()");
    const keyboard = { trusted: key, after: await read() };
    await run('window.start("auto")');
    await run("window.openLate()");
    await run("window.mountLate(); window.openedLate()");
    const explicit = await read();
    await run("window.takeLateThenName()");
    const followed = await read();
    const trusted = await press("Name");
    const used = await read();
    await run('window.start("auto", true)');
    await run("window.openEarly()");
    await run("window.openLate()");
    await run("window.lateFrame()");
    await run("window.takeEarly()");
    const fresh = await read();
    await run("window.mountLate(); window.openedLate()");
    const attached = new Promise<WebContents>((done) =>
      web.once("did-attach-webview", (_event, guest) => done(guest)),
    );
    await run('window.start("guest")');
    await run("window.mountLate()");
    const guest = await attached;
    await guest.loadURL(
      `data:text/html,${encodeURIComponent('<label>Guest note<input aria-label="Guest note" style="display:block;width:300px;height:60px"></label>')}`,
    );
    await run("window.takeName(); window.watchHostInput()");
    const guestBefore = await read();
    await run("window.takePage()");
    const byCode = await read();
    await run("window.takeName(); window.takeLate()");
    const afterCode = await read();
    const local = await guest.executeJavaScript(`(() => {
      const field = document.querySelector('input'), r = field.getBoundingClientRect();
      window.pointer = new Promise(done => addEventListener('pointerup', e => done(e.isTrusted), {once:true}));
      return {x:r.x+r.width/2,y:r.y+r.height/2};
    })()`);
    await painted();
    const point = await run<{ x: number; y: number; hit: boolean }>(
      `window.guestPoint(${local.x}, ${local.y})`,
    );
    if (!point.hit) throw Error("Covered guest field");
    // DevTools routes the native press to the guest and focuses its widget.
    // sendInputEvent bypasses that change in the embedder's focus.
    guest.debugger.attach("1.3");
    for (const type of ["mousePressed", "mouseReleased"])
      await guest.debugger.sendCommand("Input.dispatchMouseEvent", {
        type,
        x: local.x,
        y: local.y,
        button: "left",
        clickCount: 1,
      });
    guest.debugger.detach();
    const guestTrusted = await guest.executeJavaScript("window.pointer");
    await painted();
    const clicked = await run("window.guestState()");
    const receiver = webContents.getFocusedWebContents();
    if (!receiver) throw Error("No focused contents");
    await receiver.executeJavaScript(
      'window.key = new Promise(done => addEventListener("keyup", e => done(e.isTrusted), {once:true})) ; 1',
    );
    receiver.sendInputEvent({ type: "keyDown", keyCode: "x" });
    receiver.sendInputEvent({ type: "char", keyCode: "x" });
    receiver.sendInputEvent({ type: "keyUp", keyCode: "x" });
    const typed = await receiver.executeJavaScript("window.key");
    const guestPage = {
      before: guestBefore,
      byCode,
      afterCode,
      trusted: guestTrusted,
      clicked,
      typed,
      value: await guest.executeJavaScript('document.querySelector("input").value'),
    };
    await run('window.start("overlay")');
    await run("window.mountLate(); window.overlayReady()");
    const overlay = await read();
    const result = {
      mounts,
      keyboard,
      explicit,
      followed,
      trusted,
      used,
      fresh,
      page: guestPage,
      overlay,
    };
    await new Promise<void>((done, fail) =>
      process.stdout.write(`FOCUS ${JSON.stringify(result)}\n`, (e) => (e ? fail(e) : done())),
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
