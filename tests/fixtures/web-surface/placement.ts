import assert from "node:assert/strict";
import { loadavg } from "node:os";
import { performance } from "node:perf_hooks";
import type { BrowserWindow, NativeImage, WebContents } from "electron";

/** What the engine does in Electron's own compositor, with a real guest:
 * the fixture page (`placement-slots.tsx`) measures placement, and this
 * checks what only the guest and the screen can say. */
export async function placement(options: {
  window: BrowserWindow;
  guest: WebContents;
  state(): { revision: string; commits: number };
  /** A picture of the page, as its quark asks for one: its size. */
  capture(): Promise<unknown>;
}) {
  const { window, guest } = options;
  const host = window.webContents;
  const js = <T>(code: string): Promise<T> => host.executeJavaScript(code);
  const page = <T>(code: string): Promise<T> => guest.executeJavaScript(code);
  // What a reload would lose: typed text, scroll, an open socket, the time origin.
  await page(
    `document.documentElement.style.background='#00ff00';document.body.style.cssText='margin:0;height:4000px;background:#00ff00';document.body.innerHTML='<input id=kept style="position:fixed;left:8px;top:8px"><div style="height:4000px"></div>';document.getElementById('kept').value='typed';scrollTo(0,1234);window.socket=new WebSocket(${JSON.stringify(process.env.SOCKET_URL)}); window.socketReady=new Promise(resolve=>socket.addEventListener('open',resolve,{once:true}));window.echo=async token=>{await socketReady;return new Promise(resolve=>{const got=e=>{if(e.data===token){socket.removeEventListener('message',got);resolve(e.data)}};socket.addEventListener('message',got);socket.send(token)})};1`,
  );
  const alive = async (token: string) => {
    assert.equal(await page(`echo(${JSON.stringify(token)})`), token);
    return {
      ...(await page<object>(
        `({origin:performance.timeOrigin,text:document.getElementById('kept').value,scroll:scrollY,socket:socket.readyState})`,
      )),
      ...options.state(),
      guest: guest.id,
    };
  };
  // A press routed as the person's is reaches a page in reach; with its place
  // out of reach, under an inert ancestor, it lands on what is under the page.
  await page("window.presses=0;addEventListener('mousedown',()=>{window.presses++});1");
  host.debugger.attach("1.3");
  const press = async () => {
    const at = await js<{ x: number; y: number }>("fixture.slot()");
    for (const type of ["mousePressed", "mouseReleased"])
      await host.debugger.sendCommand("Input.dispatchMouseEvent", {
        type,
        x: Math.round(at.x + 100),
        y: Math.round(at.y + 100),
        button: "left",
        clickCount: 1,
      });
    await js("fixture.frames(2)");
    return {
      page: await page<number>("window.presses"),
      matter: await js<string[]>("fixture.presses()"),
    };
  };
  const inReach = await press();
  const under = await js<string>("fixture.reach(true)");
  const outOfReach = await press();
  await js("fixture.reach(false)");
  const reach = { inReach, under, outOfReach, back: await press() };
  // For a screen reader the page is inside its window: the dialogs its guest
  // is in, in Chromium's own accessibility tree.
  await host.debugger.sendCommand("Accessibility.enable");
  const { root } = (await host.debugger.sendCommand("DOM.getDocument", { depth: 0 })) as {
    root: { nodeId: number };
  };
  const { nodeId } = (await host.debugger.sendCommand("DOM.querySelector", {
    nodeId: root.nodeId,
    selector: "webview",
  })) as { nodeId: number };
  const { nodes } = (await host.debugger.sendCommand("Accessibility.getPartialAXTree", {
    nodeId,
    fetchRelatives: true,
  })) as { nodes: { role?: { value: string }; name?: { value: string } }[] };
  const readIn = nodes
    .filter((node) => node.role?.value === "dialog")
    .map((node) => node.name?.value);
  host.debugger.detach();
  const before = await alive("before");
  // An empty layer over the window's pages leaves the page its pointer.
  const hit = await js<string>(
    "(()=>{const r=fixture.slot();return document.elementFromPoint(r.x+100,r.y+100)?.tagName})()",
  );
  const pixel = (image: NativeImage, x: number, y: number) => {
    const data = image.toBitmap();
    const at = (y * image.getSize().width + x) * 4;
    return [data[at + 2], data[at + 1], data[at]];
  };
  /** How long after `change` the page's pixels show in the place now showing
   * it, and whether any capture after that lost them. */
  const shows = async (change: string) => {
    const loadBefore = loadavg()[0] ?? Number.NaN;
    const start = performance.now();
    await js(`${change};1`);
    const target = await js<{ x: number; y: number }>("fixture.slot()");
    let firstMs = 0;
    let blankAfter = 0;
    for (let sample = 0; sample < 8; sample++) {
      await js("fixture.frames(1)");
      let image = await host.capturePage();
      const width = await js<number>("innerWidth");
      if (image.getSize().width !== width) image = image.resize({ width });
      const green =
        JSON.stringify(pixel(image, Math.round(target.x + 100), Math.round(target.y + 100))) ===
        "[0,255,0]";
      if (green && !firstMs) firstMs = performance.now() - start;
      else if (firstMs && !green) blankAfter++;
    }
    return { firstMs, blankAfter, loadBefore, loadAfter: loadavg()[0] ?? Number.NaN };
  };
  const measured = {
    hit,
    idle: await js("fixture.idle()"),
    stream: await js("fixture.stream()"),
    still: await js("fixture.still()"),
    scrolled: await js("fixture.scrolled()"),
    drag: await js("fixture.drag()"),
    banner: await js("fixture.banner()"),
    flight: await js("fixture.motion('flight')"),
    arrival: await js("fixture.motion('arrival')"),
    pages: await js("fixture.pages()"),
    slide: await js("fixture.slide()"),
    decorative: await js("fixture.decorative()"),
    scripted: await js("fixture.scripted()"),
    clipped: await js("fixture.clipped()"),
    reenter: await js("fixture.reenter()"),
    crop: await js("fixture.crop()"),
    cut: await js("fixture.cut()"),
    stack: await js("fixture.stack()"),
    reach,
    readIn,
  };
  // The second window draws the page too, Show here brings it back, no place
  // parks it, and a place brings it back: one guest throughout.
  const moved = await shows("fixture.update({second:true})");
  const afterMove = await alive("moved");
  const leftBehind = await js<string>("document.getElementById('settings').textContent");
  const back = await shows(
    "[...document.querySelectorAll('#settings button')].find(b=>b.textContent==='Show here').click()",
  );
  await js("fixture.update({first:false,second:false});1");
  await js("fixture.frames(2)");
  const whileParked = await alive("parked");
  /** How many frames the page draws in half a second. */
  const draws = () =>
    page<number>(
      "new Promise(done=>{let n=0;const t=()=>{n++;requestAnimationFrame(t)};requestAnimationFrame(t);setTimeout(()=>done(n),500)})",
    );
  const parked = { size: await page<number[]>("[innerWidth, innerHeight]"), draws: await draws() };
  // A place keeps it drawn without showing it: an agent's tab out of sight.
  // The person was typing in it: it gives their keys up as it goes.
  await js("fixture.update({first:true});1");
  window.show();
  window.focus();
  host.focus();
  await js("document.querySelector('.matter-web-surface[tabindex]').focus();1");
  await js("fixture.frames(2)");
  // Its window is put away while the person types in it: it gives their keys up.
  await js("document.getElementById('settings').hidden=true;fixture.update({layouts:101});1");
  await js("fixture.frames(2)");
  const putAway = await page<boolean>("document.hasFocus()");
  await js("document.getElementById('settings').hidden=false;fixture.update({layouts:102});1");
  await js("document.querySelector('.matter-web-surface[tabindex]').focus();1");
  await js("fixture.frames(2)");
  const focusedBefore = await page<boolean>("document.hasFocus()");
  await js("fixture.update({outOfSight:true});1");
  await js("fixture.frames(3)");
  const at = await js<{ x: number; y: number }>("fixture.slot()");
  let image = await host.capturePage();
  const width = await js<number>("innerWidth");
  if (image.getSize().width !== width) image = image.resize({ width });
  const outOfSight = {
    putAway,
    focused: [focusedBefore, await page<boolean>("document.hasFocus()")],
    draws: await draws(),
    picture: await options.capture(),
    pixel: pixel(image, Math.round(at.x + 100), Math.round(at.y + 100)),
    hit: await js<string>(
      "(()=>{const r=fixture.slot();return document.elementFromPoint(r.x+100,r.y+100)?.tagName})()",
    ),
    state: await alive("outOfSight"),
  };
  const restored = await shows("fixture.update({outOfSight:false})");
  const afterRestore = await alive("restored");
  return {
    ...measured,
    before,
    continuity: [afterMove, whileParked, outOfSight.state, afterRestore],
    leftBehind,
    parked,
    outOfSight,
    moved,
    back,
    restored,
  };
}
