import { dirname, join } from "node:path";
import { BrowserWindow } from "electron";
import { drawn } from "../electron-main.ts";

void drawn({ width: 360, height: 780, useContentSize: true }, async (window, file) => {
  const page = window.webContents;
  page.debugger.attach("1.3");
  const send = (method: string, params: object) => page.debugger.sendCommand(method, params);
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  // At once: where things end is measured, never how they move there.
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await page.insertCSS("* { animation: none !important; transition: none !important; }");
  const run = (code: string) => page.executeJavaScript(code);
  const settle = async () => {
    for (let i = 0; i < 4; i++) await run("new Promise(requestAnimationFrame)");
    return run("measure()");
  };
  const size = (width: number, height: number) =>
    send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  /** A finger's tap, as the screen gives it. */
  const tap = async (selector: string, after = 400) => {
    const { x, y } = await run(`at(${JSON.stringify(selector)})`);
    await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    // The click a tap makes comes after it.
    await run(`new Promise((done) => setTimeout(done, ${after}))`);
  };
  const set = (next: object) => run(`set(${JSON.stringify(next)})`);
  const LINE = ".conversation-composer textarea";
  const LOG = '[role="log"]';
  const scenes: Record<string, unknown> = {};
  await size(360, 780);
  scenes.rest = await settle();
  await tap(LINE);
  scenes.open = await settle();
  await size(360, 460);
  scenes.keyboard = await settle();
  await size(360, 780);
  scenes.keyboardGone = await settle();
  // Reading back, an open and a close leave the place.
  await run("readBack()");
  scenes.reading = await settle();
  await tap(LINE);
  scenes.readingOpen = await settle();
  await tap(LOG);
  scenes.readingClosed = await settle();
  await run("toEnd()");
  await settle();
  // A card answered over an open box leaves its room; the box's own closing, none.
  await set({ card: true });
  scenes.card = await settle();
  await tap(LINE);
  scenes.cardOpen = await settle();
  await set({ card: false });
  scenes.cardGone = await settle();
  await tap(LOG);
  scenes.cardGoneClosed = await settle();
  // The draft's first words, whatever line it was left on.
  await set({ text: `First line of it\n${"more\n".repeat(20)}` });
  await tap(LINE);
  scenes.draftOpen = await settle();
  await tap(LOG);
  scenes.draft = await settle();
  await tap(".conversation-send");
  scenes.sentFromLine = await settle();
  await set({ text: "", running: true });
  scenes.running = await settle();
  await tap(".conversation-stop");
  scenes.stopped = await settle();
  await set({ running: false, blocked: true });
  scenes.blocked = await settle();
  await tap(LINE);
  scenes.blockedOpen = await settle();
  await tap(LOG);
  await set({ blocked: false, list: true });
  scenes.list = await settle();
  await size(780, 360);
  await set({ list: false });
  scenes.landscape = await settle();
  // Tilted at the end, on a page short enough for the box's tighter form, with motion as it is.
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
  });
  const moved = async () => {
    await run("atRest()");
    return settle();
  };
  // A question with the keyboard up, in the room a conversation has on a phone under Code's head.
  await set({ question: true, head: 115 });
  await size(360, 431);
  await tap(LINE);
  scenes.question = await settle();
  await set({ question: false });
  await tap(LOG);
  await size(360, 675);
  await run("toEnd()");
  scenes.upright = await moved();
  for (const tilt of ["tilt1", "tilt2", "tilt3"]) {
    await size(726, 336);
    scenes[tilt] = await moved();
    await size(360, 675);
    scenes[`${tilt}Back`] = await moved();
  }
  // Open, the box stays open on its side and back.
  await tap(LINE);
  await size(726, 336);
  scenes.openTilted = await moved();
  await size(360, 675);
  scenes.openTiltedBack = await moved();
  await tap(LOG);
  // The row of the thread already open, at its end and scrolled back.
  await set({ list: true });
  await settle();
  await tap("nav button");
  scenes.pickedAtEnd = await run("measure()");
  await run("readBack()");
  scenes.beforePick = await moved();
  await set({ list: true });
  await settle();
  await tap("nav button");
  scenes.picked = await moved();
  await run("toEnd()");
  // A turn starts and ends, with a draft and without.
  scenes.idle = await moved();
  await set({ running: true });
  scenes.turn = await settle();
  await set({ text: "And then stop" });
  scenes.turnDraft = await settle();
  // Stop pressed twice: the second tap meets the draft's Send, just come.
  await tap(".conversation-stop", 40);
  await tap(".conversation-send");
  scenes.stoppedTwice = await settle();
  await run("new Promise((done) => setTimeout(done, 1500))");
  scenes.idleDraft = await settle();
  await tap(".conversation-send");
  scenes.sentLater = await settle();
  await set({ text: "" });
  await tap(LINE);
  await tap(".conversation-attach");
  scenes.addMenu = await settle();
  scenes.carried = [await run("carried()"), await run("carried(240)"), await run("carried(700)")];

  const dir = dirname(file);
  // 2) Short compact page composer layout (formerly phone-composer-layout).
  const composerWindow = new BrowserWindow({
    width: 800,
    height: 360,
    useContentSize: true,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  let composerLayout: unknown;
  try {
    const cPage = composerWindow.webContents;
    await composerWindow.loadFile(join(dir, "phone-composer-layout.html"));
    cPage.debugger.attach("1.3");
    await cPage.debugger.sendCommand("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 5,
    });
    await cPage.insertCSS("* { animation: none !important; transition: none !important; }");
    const cMeasure = `(() => {
        const height = window.innerHeight;
        const subagents = document.querySelector(".conversation-now")?.getBoundingClientRect();
        const box = document.querySelector(".conversation-composer").getBoundingClientRect();
        const send = document.querySelector(".conversation-send");
        const sendBox = send.getBoundingClientRect();
        const at = document.elementFromPoint(
          sendBox.left + sendBox.width / 2,
          sendBox.top + sendBox.height / 2,
        );
        return {
          subagents: subagents ? Math.round(subagents.height) : 0,
          boxHeight: Math.round(box.height),
          sendHeight: Math.round(sendBox.height),
          sendInside: sendBox.top >= 0 && sendBox.bottom <= height + 0.5,
          sendHit: sendBox.height > 0 && send.contains(at),
        };
      })()`;
    const cSettle = async () => {
      await cPage.executeJavaScript("new Promise(requestAnimationFrame)");
      await cPage.executeJavaScript("new Promise(requestAnimationFrame)");
      return cPage.executeJavaScript(cMeasure);
    };
    const landscape = await cSettle();
    await cPage.executeJavaScript(
      `document.querySelector(".conversation-composer textarea").focus()`,
    );
    const landscapeFocused = await cSettle();
    composerWindow.setContentSize(800, 180);
    const keyboard180 = await cSettle();
    composerWindow.setContentSize(800, 150);
    const keyboard150 = await cSettle();
    composerWindow.setContentSize(360, 780);
    const portraitFocused = await cSettle();
    composerLayout = {
      landscape,
      landscapeFocused,
      keyboard180,
      keyboard150,
      portraitFocused,
    };
  } finally {
    composerWindow.destroy();
  }

  // 3) Phone subagents (formerly phone-subagents).
  const subagentsWindow = new BrowserWindow({
    show: true,
    width: 360,
    height: 780,
    useContentSize: true,
    frame: false,
    webPreferences: { backgroundThrottling: false },
  });
  let phoneSubagents: unknown;
  try {
    const web = subagentsWindow.webContents;
    await subagentsWindow.loadFile(join(dir, "phone-subagents.html"));
    web.debugger.attach("1.3");
    await web.debugger.sendCommand("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 5,
    });
    const subScenes = await web.executeJavaScript("window.scenes()");
    const sized: unknown[] = [];
    for (;;) {
      const nextSize = await web.executeJavaScript("window.wants?.shift()");
      if (!nextSize) break;
      const [width, height, , scale] = nextSize;
      if (scale)
        await web.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
          width,
          height,
          deviceScaleFactor: scale,
          mobile: true,
        });
      else subagentsWindow.setContentSize(width, height);
      sized.push(await web.executeJavaScript(`window.sized(...${JSON.stringify(nextSize)})`));
    }
    phoneSubagents = { ...subScenes, sized };
  } finally {
    subagentsWindow.destroy();
  }

  process.stdout.write(
    `REST ${JSON.stringify({ rest: scenes, composerLayout, phoneSubagents })}\n`,
  );
});
