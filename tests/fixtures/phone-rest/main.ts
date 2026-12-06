import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

async function main() {
  const file = process.argv.at(-1) ?? "";
  app.setPath("userData", join(dirname(file), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 360,
    height: 780,
    useContentSize: true,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  const page = window.webContents;
  try {
    await window.loadFile(file);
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
      await run("new Promise((done) => setTimeout(done, 700))");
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

    // 4) Agent picker layout under a finger (formerly picker-layout).
    const pickerWindow = new BrowserWindow({
      width: 360,
      height: 780,
      useContentSize: true,
      show: true,
      webPreferences: { contextIsolation: true, sandbox: true },
    });
    let pickerLayout: unknown;
    try {
      const pPage = pickerWindow.webContents;
      const pickerFile = join(dir, "picker-layout.html");
      await pickerWindow.loadFile(pickerFile);
      pPage.debugger.attach("1.3");
      await pPage.debugger.sendCommand("Emulation.setTouchEmulationEnabled", {
        enabled: true,
        maxTouchPoints: 5,
      });
      const until = (expr: string) =>
        pPage.executeJavaScript(`new Promise((done, fail) => {
          let left = 300;
          const at = () => (${expr}) ? done() : --left > 0 ? requestAnimationFrame(at) : fail(new Error("Not drawn: " + document.body.innerText.slice(0, 300)));
          at();
        })`);
      const frames = () =>
        pPage.executeJavaScript(
          "new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))",
        );
      const readPicker = () =>
        pPage.executeJavaScript(`(() => {
          const menu = document.querySelector('[role="dialog"][aria-label="Agent and model"]');
          const box = menu.getBoundingClientRect();
          const seen = (row) => {
            const r = row.getBoundingClientRect();
            const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return r.height > 0 && row.contains(at);
          };
          const group = (label) => {
            const rows = [...(menu.querySelector('[role="radiogroup"][aria-label="' + label + '"]')?.querySelectorAll('.conversation-picker-row') ?? [])];
            return { rows: rows.length, seen: rows.filter(seen).length };
          };
          const rail = menu.querySelector('.conversation-picker-rail');
          const shownIn = rail.getBoundingClientRect();
          const all = [...menu.querySelectorAll('.conversation-picker-agent')];
          const tabs = all.every((tab) => {
            const r = tab.getBoundingClientRect();
            if (r.width < 39.5 || r.height < 39.5) return false;
            if (r.top < shownIn.top || r.bottom > shownIn.bottom) return true;
            const x = r.left + r.width / 2, y = r.top + r.height / 2;
            return [[-19, 0], [19, 0], [0, -19], [0, 19]].every(([dx, dy]) =>
              document.elementFromPoint(x + dx, y + dy)?.closest('.conversation-picker-agent') === tab);
          });
          const pane = menu.querySelector('.conversation-picker-pane');
          const foot = menu.querySelector('.conversation-picker-foot');
          const paneBox = pane?.getBoundingClientRect();
          const footBox = foot && !foot.hidden ? foot.getBoundingClientRect() : null;
          const plan = foot?.querySelector('button[aria-label="Permissions"]');
          const planBox = plan?.getBoundingClientRect();
          const planAt = planBox
            ? document.elementFromPoint(planBox.left + planBox.width / 2, planBox.top + planBox.height / 2)
            : null;
          const fastSwitch = menu.querySelector('[role="switch"]');
          const fastMode = Boolean(fastSwitch && fastSwitch.getBoundingClientRect().height > 0);
          const effortGroup = menu.querySelector('.conversation-picker-values[data-effort]');
          const effortShown = Boolean(effortGroup && effortGroup.getBoundingClientRect().height > 0);
          return {
            top: box.top, bottom: box.bottom, height: box.height,
            models: group('Model'), effort: group('Effort'), tabs, tabCount: all.length,
            focusMoved: menu.contains(document.activeElement),
            fastMode,
            effortShown,
            paneAboveFoot: !footBox || !paneBox || paneBox.bottom <= footBox.top + 0.5,
            planHit: !plan || (planBox.height > 0 && plan.contains(planAt)),
          };
        })()`);
      const openPicker = async () => {
        await until(
          "matchMedia('(pointer: coarse)').matches && document.querySelector('button[aria-label=\"Agent and model\"]')",
        );
        await pPage.executeJavaScript(
          `document.querySelector('button[aria-label="Agent and model"]').click()`,
        );
        await until("document.querySelectorAll('.conversation-picker-row').length >= 2");
        await until(
          "getComputedStyle(document.querySelector('[role=\"dialog\"][aria-label=\"Agent and model\"]')).opacity === '1'",
        );
        await frames();
        return readPicker();
      };
      const opened = await openPicker();
      await pPage.executeJavaScript(
        `[...document.querySelectorAll('[role="radio"]')].find((b) => b.getAttribute('aria-label') === 'Codex').click()`,
      );
      await until(
        "[...document.querySelectorAll('.conversation-picker-row')].some((row) => row.textContent.includes('codex model'))",
      );
      await frames();
      const looking = await readPicker();
      pickerWindow.setContentSize(360, 360);
      await pickerWindow.loadFile(pickerFile);
      const pKeyboard = await openPicker();
      await pPage.executeJavaScript(`(() => {
        const input = document.querySelector('input[aria-label="Search models"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "claude");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await frames();
      const searched = await readPicker();
      await pPage.executeJavaScript(`(() => {
        const input = document.querySelector('input[aria-label="Search models"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await frames();
      const cleared = await readPicker();
      pickerWindow.setContentSize(800, 360);
      await pickerWindow.loadFile(pickerFile);
      const side = await openPicker();
      pickerWindow.setContentSize(800, 230);
      await pickerWindow.loadFile(pickerFile);
      const short = await openPicker();
      pickerLayout = {
        upright: { height: 780, opened, looking },
        keyboard: { height: 360, opened: pKeyboard, searched, cleared },
        side: { height: 360, opened: side },
        short: { height: 230, opened: short },
      };
    } finally {
      pickerWindow.destroy();
    }

    process.stdout.write(
      `REST ${JSON.stringify({ rest: scenes, composerLayout, phoneSubagents, pickerLayout })}\n`,
    );
  } catch (error) {
    process.stderr.write(`${String(error)}\n`);
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
void main();
