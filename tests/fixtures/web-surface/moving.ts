import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type { BrowserWindow, NativeImage, WebContents } from "electron";

/** A native compositor experiment, independent of product placement code. */
export async function movingPage(options: {
  window: BrowserWindow;
  guest: WebContents;
  state: () => { revision: string; commits: number };
  close: () => Promise<unknown>;
}) {
  const { window, guest } = options;
  const host = window.webContents;
  const home = process.env.HOME_DIR;
  assert(home, "No fixture home");
  const folder = process.env.MOVING_PAGE_SCREENSHOTS || join(home, "proof");
  mkdirSync(folder, { recursive: true });
  const report: Record<string, unknown> = {
    platform: process.platform,
    electron: process.versions.electron,
  };
  const js = <T>(code: string): Promise<T> => host.executeJavaScript(code);
  const page = <T>(code: string): Promise<T> => guest.executeJavaScript(code);
  const frame = () =>
    js<number>("new Promise(resolve => requestAnimationFrame(() => resolve(performance.now())))");
  const paint = async () => {
    await frame();
    await frame();
  };
  const capture = async (name?: string) => {
    const image = await host.capturePage();
    if (name) writeFileSync(join(folder, `${name}.png`), image.toPNG());
    const width = await js<number>("innerWidth");
    return image.getSize().width === width ? image : image.resize({ width });
  };
  const pixel = (image: NativeImage, x: number, y: number) => {
    const bytes = image.toBitmap();
    const at = (y * image.getSize().width + x) * 4;
    return [bytes[at + 2], bytes[at + 1], bytes[at]];
  };
  const points = {
    guest: [240, 180],
    glass: [450, 410],
    edge: [301, 250],
    corner: [308, 228],
    shadow: [285, 310],
    over: [90, 150],
  } as const;
  const pixels = (image: NativeImage) =>
    Object.fromEntries(Object.entries(points).map(([key, [x, y]]) => [key, pixel(image, x, y)]));
  host.debugger.attach("1.3");
  try {
    window.show();
    // The guest owns the connection and its mutable state; recreating it loses these values.
    await page(`document.body.innerHTML = '<input id="field" style="position:fixed;left:8px;top:8px" aria-label="Kept text"><div id="pattern" style="position:fixed;left:240px;top:100px;width:200px;height:200px;background:linear-gradient(to right,#00ff00 50%,#0000ff 50%)"></div><div id="marker" style="position:fixed;left:140px;top:60px;width:30px;height:30px;background:#00ff40"></div>';
      document.documentElement.style.cssText = 'background:#00ff00;scroll-behavior:auto';
      document.body.style.cssText = 'margin:0;height:4000px;background:#00ff00';
      document.getElementById('field').value = 'typed'; scrollTo(0,1234);
      window.presses = []; addEventListener('mousedown', e => presses.push([e.clientX,e.clientY]));
      window.socket = new WebSocket(${JSON.stringify(process.env.SOCKET_URL)});
      window.socketReady = new Promise((resolve,reject) => { socket.addEventListener('open',resolve,{once:true}); socket.addEventListener('error',reject,{once:true}); });
      window.echo = async token => { await socketReady; return new Promise((resolve,reject) => { const hear = e => { if(e.data === token) { socket.removeEventListener('message',hear); resolve(e.data); } }; socket.addEventListener('message',hear); socket.addEventListener('close',() => reject(new Error('Socket closed')),{once:true}); socket.send(token); }); }; 1`);
    let serial = 0;
    const snapshot = async () => {
      const echo = await page<string>(`echo(${JSON.stringify(`live-${++serial}`)})`);
      assert.equal(echo, `live-${serial}`);
      return {
        ...(await page<object>(
          `({origin:performance.timeOrigin, field:document.getElementById('field').value, scroll:scrollY, socket:socket.readyState, size:[innerWidth,innerHeight]})`,
        )),
        ...options.state(),
        guest: guest.id,
      };
    };
    report.first = await snapshot();
    await paint();
    // The guest paints in its own renderer, which the host's frames don't
    // wait for: before judging what covers it, its pixels must have reached
    // the window, waited for a frame at a time as `measure` waits below.
    let initial = await capture("01-stacked");
    for (
      let frames = 0;
      frames < 120 && JSON.stringify(pixels(initial).guest) !== "[0,255,0]";
      frames++
    ) {
      await frame();
      initial = await capture("01-stacked");
    }
    const stacked = pixels(initial);
    // Remove only B to establish its contribution at the same guest coordinates.
    await js("document.getElementById('b').style.visibility='hidden'; 1");
    await paint();
    const uncovered = pixels(await capture("02-without-b"));
    await js("document.getElementById('b').style.visibility=''; 1");
    await paint();
    const press = async (x: number, y: number) => {
      const before = await js<number>("fixture.presses.length");
      const beforeGuest = await page<number>("presses.length");
      for (const type of ["mousePressed", "mouseReleased"])
        await host.debugger.sendCommand("Input.dispatchMouseEvent", {
          type,
          x,
          y,
          button: "left",
          clickCount: 1,
        });
      // A compositor round trip drains the dispatched input in both renderers.
      await paint();
      return {
        host: await js<string[]>(`fixture.presses.slice(${before})`),
        guest: (await page<number>("presses.length")) - beforeGuest,
      };
    };
    const frontPresses = [];
    for (const [x, y] of [points.glass, points.edge, points.corner])
      frontPresses.push(await press(x, y));
    const guestPress = await press(...points.guest);
    report.stacking = { stacked, uncovered, frontPresses, guestPress };
    writeFileSync(join(folder, "results.json"), JSON.stringify(report, null, 2));
    assert.deepEqual(
      stacked.guest,
      [0, 255, 0],
      "uncovered guest must paint before judging stacking",
    );
    for (const name of ["glass", "edge", "corner", "shadow"] as const) {
      assert.deepEqual(uncovered[name], [0, 255, 0], `${name} reference must be guest pixels`);
      assert.notDeepEqual(
        stacked[name],
        uncovered[name],
        `B must draw its ${name} over guest pixels`,
      );
    }
    for (const press of frontPresses)
      assert.deepEqual(
        press,
        { host: ["b"], guest: 0 },
        "B receives each covered press, never the guest",
      );
    assert.deepEqual(
      guestPress,
      { host: [], guest: 1 },
      "positive control: guest receives an uncovered press",
    );

    const over = { pixel: stacked.over, press: await press(...points.over) };
    report.over = over;
    assert.deepEqual(over.pixel, [255, 0, 255]);
    assert.deepEqual(over.press, { host: ["over"], guest: 0 });

    // Observation only: compare a guest's sharp green/blue boundary under the glass.
    const sampleBlur = (image: NativeImage) =>
      Array.from({ length: 9 }, (_, i) => pixel(image, 395 + i, 280));
    const blurred = sampleBlur(await capture("03-backdrop-filter"));
    await js("document.getElementById('b').style.backdropFilter='none'; 1");
    await paint();
    const unblurred = sampleBlur(await capture("04-no-backdrop-filter"));
    report.backdrop = {
      blurred,
      unblurred,
      changesGuestBoundary: JSON.stringify(blurred) !== JSON.stringify(unblurred),
    };
    await js("document.getElementById('b').style.backdropFilter=''; 1");

    // Native hit-test controls above count as person input and advance the revision.
    report.first = await snapshot();
    const continuity: object[] = [];
    const same = async () => {
      const current = await snapshot();
      continuity.push(current);
      return current;
    };
    const measure = async (
      name: string,
      change: string,
      at: readonly [number, number],
      expected: readonly [number, number, number],
    ) => {
      const loadBefore = loadavg();
      const start = performance.now();
      await js(
        `fixture.measure = {frames:0,active:true}; (() => { const tick = () => { if(fixture.measure.active) { fixture.measure.frames++; requestAnimationFrame(tick); } }; requestAnimationFrame(tick); })(); ${change}; 1`,
      );
      let samples = 0;
      for (; samples < 120; samples++) {
        await frame();
        const image = await capture();
        if (JSON.stringify(pixel(image, ...at)) === JSON.stringify(expected)) {
          const elapsedMs = performance.now() - start;
          const frames = await js<number>("fixture.measure.active=false; fixture.measure.frames");
          const loadAfter = loadavg();
          await capture(name);
          return {
            name,
            elapsedMs,
            frames,
            samples: samples + 1,
            loadBefore,
            loadAfter,
            trusted:
              process.platform !== "win32" &&
              (loadBefore[0] ?? Infinity) <= 10 &&
              (loadAfter[0] ?? Infinity) <= 10,
          };
        }
      }
      await js("fixture.measure.active=false; 1");
      await capture(`${name}-failed`);
      throw new Error(`${name}: no fresh guest pixels in ${samples} captures; load ${loadavg()}`);
    };
    const parked: object[] = [];
    report.parking = parked;
    for (const [name, hide, restore] of [
      ["offscreen", "fixture.frame.style.left='-10000px'", "fixture.place('a')"],
      [
        "visibility",
        "fixture.frame.style.visibility='hidden'",
        "fixture.frame.style.visibility=''",
      ],
      ["display", "fixture.frame.style.display='none'", "fixture.frame.style.display='flex'"],
    ]) {
      const loadBefore = loadavg();
      const start = performance.now();
      await js(`${hide}; 1`);
      await paint();
      const hiddenPixel = pixel(await capture(`05-${name}-parked`), 210, 170);
      assert.notDeepEqual(hiddenPixel, [0, 255, 64], `${name} really hides the guest`);
      // This is the experiment's requested five-second park, not a readiness wait.
      await new Promise((resolve) => setTimeout(resolve, 5000));
      const parkedMs = performance.now() - start;
      const parkLoadAfter = loadavg();
      await page("document.getElementById('marker').style.background='#00e040'; 1");
      const restored = await measure(
        `06-${name}-restored`,
        restore || "",
        [210, 170],
        [0, 224, 64],
      );
      parked.push({
        name,
        parkedMs,
        loadBefore,
        loadAfter: parkLoadAfter,
        hiddenPixel,
        restored,
        state: await same(),
      });
      await page("document.getElementById('marker').style.background='#00ff40'; 1");
      await paint();
    }

    // A raise writes z-index alone: no reparent, geometry or guest change.
    const geometry = () =>
      js<object>(
        "(() => {const r=fixture.frame.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()",
      );
    const beforeRaise = await geometry();
    const raised = await measure(
      "07-raised",
      "document.getElementById('a').style.zIndex='106'; fixture.frame.style.zIndex='107'; document.getElementById('over-a').style.zIndex='108'",
      points.glass,
      [0, 255, 0],
    );
    const raise = {
      before: beforeRaise,
      after: await geometry(),
      pixel: pixel(await capture(), ...points.glass),
      timing: raised,
      state: await same(),
    };
    report.raise = raise;
    assert.deepEqual(raise.after, beforeRaise);
    assert.deepEqual(raise.pixel, [0, 255, 0]);
    await page("document.getElementById('marker').style.background='#00e040'; 1");
    const moved = await measure(
      "08-in-b",
      "document.getElementById('a').style.zIndex='100'; document.getElementById('over-a').style.zIndex='102'; fixture.place('b')",
      [470, 330],
      [0, 224, 64],
    );
    report.move = {
      timing: moved,
      geometry: await geometry(),
      state: await same(),
      oldPixel: pixel(await capture(), 240, 180),
    };
    const back = await measure("09-back-in-a", "fixture.place('a')", [210, 170], [0, 224, 64]);
    report.back = { timing: back, state: await same() };
    report.continuity = continuity;
    report.beforeClose = await same();

    // Electron 45.2.3's web-view-events includes destroyed; guest-view-manager forwards it
    // via GUEST_VIEW_INTERNAL_DISPATCH_EVENT. Keep the element connected while main closes it.
    await js(
      "fixture.destroyed = new Promise(resolve => fixture.guest.addEventListener('destroyed', () => resolve({event:'destroyed', connected:fixture.guest.isConnected}), {once:true})); 1",
    );
    const closed = new Promise<void>((resolve) => guest.once("destroyed", () => resolve()));
    await options.close();
    await closed;
    report.destroyed = {
      main: guest.isDestroyed(),
      element: await js<object>("fixture.destroyed"),
      events: await js<string[]>("fixture.ended"),
    };
    await paint();
    await capture("10-main-closed");
    writeFileSync(join(folder, "results.json"), JSON.stringify(report, null, 2));
    return report;
  } catch (error) {
    report.failure = error instanceof Error ? error.message : String(error);
    await capture("failure");
    writeFileSync(join(folder, "results.json"), JSON.stringify(report, null, 2));
    throw error;
  } finally {
    if (host.debugger.isAttached()) host.debugger.detach();
  }
}
