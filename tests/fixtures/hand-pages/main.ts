import { drawn } from "../electron-main.ts";

const WIDTH = 360;
const HEIGHT = 800;
/** How many times slower than this computer the timed runs are, a phone's. */
const SLOWER = 4;

void drawn({ width: WIDTH, height: HEIGHT, useContentSize: true }, async (window) => {
  const page = window.webContents;
  page.debugger.attach("1.3");
  const send = (method: string, params: object = {}) => page.debugger.sendCommand(method, params);
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Emulation.setDeviceMetricsOverride", {
    width: WIDTH,
    height: HEIGHT,
    deviceScaleFactor: 1,
    mobile: true,
  });
  const loaded = new Promise<void>((done) => page.once("did-finish-load", () => done()));
  page.reload();
  await loaded;
  const run = (code: string) => page.executeJavaScript(code);
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const touch = (type: string, x?: number, y = 400) =>
    send("Input.dispatchTouchEvent", { type, touchPoints: x === undefined ? [] : [{ x, y }] });
  const tap = async (x: number, y: number) => {
    await touch("touchStart", x, y);
    await touch("touchEnd");
  };
  /** A finger along `path`, `step` ms between its places. */
  const drag = async (path: readonly (readonly [number, number])[], step: number, lift = true) => {
    const [first, ...rest] = path;
    if (first) await touch("touchStart", ...first);
    for (const at of rest) {
      await wait(step);
      await touch("touchMove", ...at);
    }
    if (lift) await touch("touchEnd");
  };
  const across = (from: number, to: number, count: number, y = 400) =>
    Array.from({ length: count + 1 }, (_, at) => [from + ((to - from) * at) / count, y] as const);
  await run("ready()");
  const read = () => run("read()");
  const seen: Record<string, unknown> = { opened: await read() };
  await run("scrollTo(640, 0)");
  await wait(100);
  await tap(180, 400);
  await wait(120);
  seen.pushing = await run("now()");
  seen.picked = await read();
  await run("scrollTo(640, 3000)");
  await wait(100);
  // Short and slow comes back, and the same finger down the page scrolls it.
  await drag(across(6, 90, 8), 40, false);
  seen.dragged = await run("now()");
  await wait(200);
  await touch("touchEnd");
  seen.short = await read();
  await drag(across(6, 260, 12), 30, false);
  await wait(200);
  await touch("touchEnd");
  seen.long = await read();
  await tap(180, 400);
  await read();
  await drag(across(6, 130, 4), 8);
  seen.fast = await read();
  // At once after a flick, a tap is a tap: the browser flung nothing.
  await tap(180, 400);
  await wait(120);
  seen.again = await read();
  await drag(
    Array.from({ length: 9 }, (_, at) => [6 + at, 200 + at * 30] as const),
    16,
  );
  await wait(400);
  seen.down = await read();
  // Read back from the middle, the conversation keeps that place behind the
  // list and behind the end panel's page.
  await drag(
    Array.from({ length: 9 }, (_, at) => [180, 200 + at * 30] as const),
    16,
  );
  await wait(400);
  seen.reading = await read();
  await run("matterBack()");
  await read();
  await tap(180, 400);
  await read();
  await wait(300);
  seen.readOn = await read();
  // The system's Back as it moves, then for good.
  await run("matterBackPreview(0.2)");
  seen.previewed = await run("matterBackPreview(0.5), now()");
  await run("matterBackPreview(null)");
  seen.calledOff = await read();
  await run("matterBackPreview(0.5), matterBack()");
  seen.gone = await read();
  await tap(180, 400);
  await read();
  await run(`document.querySelector('.matter-sidebar-main [aria-label="Changes"]').click()`);
  seen.end = await read();
  await run("matterBack()");
  seen.endBack = await read();
  // Typed in the item, then Back: the last the person did was a key.
  await run("write()");
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", text: "a" });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "a" });
  // The box's own Back first, which puts the keyboard away.
  await run("matterBack()");
  await read();
  await run("matterBack()");
  seen.typed = await read();
  await tap(180, 400);
  await read();
  seen.full = await run("full()");

  const timed = async (act: () => Promise<unknown>) => {
    await run("watch()");
    await act();
    await wait(420);
    return run("frames()");
  };
  const times = async () => ({
    back: await timed(() => run("matterBack()")),
    push: await timed(() => tap(180, 400)),
    drag: await timed(() => drag(across(6, 300, 24), 16)),
  });
  const here = await times();
  await tap(180, 400);
  await read();
  await send("Emulation.setCPUThrottlingRate", { rate: SLOWER });
  seen.times = { here, slower: await times() };

  // A window of one page on its side, the system's buttons at its end, then its start.
  await send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await send("Emulation.setDeviceMetricsOverride", {
    width: HEIGHT,
    height: WIDTH,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await page.loadURL(page.getURL().replace("page.html", "alone.html"));
  await run("ready()");
  const inset = (side: string, px: number) =>
    run(`document.documentElement.style.setProperty("--matter-inset-${side}", "${px}px")`);
  const look = (full: boolean, bare: boolean) => run(`look(${JSON.stringify({ full, bare })})`);
  await inset("right", 48);
  const right = await look(false, false);
  await inset("right", 0);
  await inset("left", 48);
  const left = await look(false, false);
  seen.alone = { right, left, full: await look(true, false), bare: await look(true, true) };
  // From its edge a finger does what Back does: nothing short of the middle, else home.
  await look(false, false);
  await drag(across(10, 300, 12, 200), 30, false);
  await wait(200);
  await touch("touchEnd");
  const short = await run("home()");
  await drag(across(10, 600, 12, 200), 30);
  await wait(300);
  seen.edge = { short, long: await run("home()") };
  process.stdout.write(`PAGES ${JSON.stringify(seen)}\n`);
});
