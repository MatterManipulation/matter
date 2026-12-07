import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const APPLY = (i: Insets) => `(() => {
  const s = document.documentElement.style;
  s.setProperty("--matter-inset-top", "${i.top}px");
  s.setProperty("--matter-inset-right", "${i.right}px");
  s.setProperty("--matter-inset-bottom", "${i.bottom}px");
  s.setProperty("--matter-inset-left", "${i.left}px");
})()`;

const MEASURE = `(() => {
  const r = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return {
      top: Math.round(b.top),
      left: Math.round(b.left),
      right: Math.round(b.right),
      bottom: Math.round(b.bottom),
      width: Math.round(b.width),
      height: Math.round(b.height),
    };
  };
  const header = document.querySelector(".floating-window-header");
  const headerHidden = getComputedStyle(header).display === "none";
  const win = r(".floating-window");
  const title = r(".window-pill");
  const mark = r(".nucleus-mark");
  const composer = r(".conversation-composer");
  const transcript = r(".conversation-transcript");
  const waiting = r(".waiting-card");
  const waitingDetail = document.querySelector(".waiting-detail");
  waitingDetail.scrollTop = waitingDetail.scrollHeight;
  const noteBox = r(".confirm-note-input");
  const answersBox = r(".confirm-answers");
  const waitingNoteAndButtonsVisible =
    noteBox.top >= waiting.top &&
    noteBox.bottom <= waiting.bottom &&
    answersBox.top >= waiting.top &&
    answersBox.bottom <= waiting.bottom;
  waitingDetail.scrollTop = 0;
  const reconnecting = r(".matter-reconnecting");

  const home = document.querySelector(".nucleus-panel");
  home.hidden = false;
  const homeRows = r(".nucleus-home-rows");
  const homeDock = r(".nucleus-home-dock > .matter-dock");
  const homeFound = r(".nucleus-home-dock .palette-list");
  const homeRowsWhole = [...document.querySelectorAll(".nucleus-home-dock .palette-row")].filter(
    (row) => {
      const b = row.getBoundingClientRect();
      return b.height > 0 && b.top >= homeFound.top && b.bottom <= homeFound.bottom;
    },
  ).length;
  home.hidden = true;

  const palette = document.querySelector(".palette");
  palette.hidden = false;
  const paletteBox = r(".palette");
  const paletteList = r(".palette > .palette-list");
  const paletteVisibleRows = [...palette.querySelectorAll(".palette-row")].filter((row) => {
    const b = row.getBoundingClientRect();
    return (
      b.height > 0 &&
      b.top >= paletteList.top - 1 &&
      b.bottom <= Math.min(paletteList.bottom, window.innerHeight) + 1
    );
  }).length;
  palette.hidden = true;

  const modal = document.querySelector(".matter-modal-backdrop");
  modal.hidden = false;
  const modalBackdrop = r(".matter-modal-backdrop");
  const modalBox = r(".matter-modal-content");
  modal.hidden = true;

  return {
    window: { top: win.top, left: win.left, right: win.right, bottom: win.bottom },
    headerHidden,
    headerBottom: headerHidden ? 0 : r(".floating-window-header").bottom,
    titleTop: headerHidden ? 0 : title.top,
    titleLeft: headerHidden ? 0 : title.left,
    titleRight: headerHidden ? 0 : title.right,
    markTop: headerHidden ? 0 : mark.top,
    markLeft: headerHidden ? 0 : mark.left,
    transcriptTop: transcript.top,
    composerLeft: composer.left,
    composerRight: composer.right,
    composerBottom: composer.bottom,
    waitingTop: waiting.top,
    waitingBottom: waiting.bottom,
    waitingRight: waiting.right,
    waitingNoteAndButtonsVisible,
    reconnectingBottom: reconnecting.bottom,
    homeRowsTop: homeRows.top,
    homeFound: { top: homeFound.top, bottom: homeFound.bottom },
    homeRowsWhole,
    homeDock: { top: homeDock.top, bottom: homeDock.bottom, left: homeDock.left, right: homeDock.right },
    paletteTop: paletteBox.top,
    paletteBottom: paletteBox.bottom,
    paletteLeft: paletteBox.left,
    paletteRight: paletteBox.right,
    paletteVisibleRows,
    modalBackdrop: {
      top: modalBackdrop.top,
      left: modalBackdrop.left,
      right: modalBackdrop.right,
      bottom: modalBackdrop.bottom,
    },
    modalTop: modalBox.top,
    modalBottom: modalBox.bottom,
    modalLeft: modalBox.left,
    modalRight: modalBox.right,
  };
})()`;

async function main() {
  const file = process.argv.at(-1) ?? "";
  const dir = dirname(file);
  app.setPath("userData", join(dir, "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 360,
    height: 800,
    useContentSize: true,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  const page = window.webContents;
  try {
    await window.loadFile(file);
    page.debugger.attach("1.3");
    await page.debugger.sendCommand("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 5,
    });
    await page.insertCSS("* { animation: none !important; transition: none !important; }");
    const frame = () => page.executeJavaScript("new Promise(requestAnimationFrame)");
    const scene = async (width: number, height: number, insets: Insets) => {
      window.setContentSize(width, height);
      await page.executeJavaScript(APPLY(insets));
      await frame();
      await frame();
      return page.executeJavaScript(MEASURE);
    };

    const portrait3 = await scene(360, 800, { top: 26, right: 0, bottom: 48, left: 0 });
    const portraitKeyboard = await scene(360, 464, { top: 26, right: 0, bottom: 0, left: 0 });
    const portraitGestures = await scene(360, 800, { top: 26, right: 0, bottom: 15, left: 0 });
    const landscapeLeft = await scene(800, 360, { top: 24, right: 48, bottom: 0, left: 26 });
    const landscapeRight = await scene(800, 360, { top: 24, right: 26, bottom: 0, left: 48 });
    const landscapeKeyboard = await scene(800, 156, { top: 24, right: 48, bottom: 0, left: 26 });
    const landscapeKeyboardShort = await scene(800, 147, {
      top: 24,
      right: 0,
      bottom: 0,
      left: 26,
    });

    // Where one more of what Home finds would fit but for the status bar.
    const landscapeKeyboardTall = await scene(800, 165, { top: 24, right: 0, bottom: 0, left: 26 });

    // Startup HTML with inline --matter-inset-top and dark color scheme.
    await window.loadFile(join(dir, "startup.html"));
    window.setContentSize(360, 800);
    await page.debugger.sendCommand("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: "dark" }],
    });
    await page.executeJavaScript(APPLY({ top: 26, right: 0, bottom: 48, left: 0 }));
    await frame();
    await frame();
    const startup = await page.executeJavaScript(`(() => {
      const el = document.querySelector(".matter-startup");
      const bg = getComputedStyle(document.documentElement).backgroundColor;
      return {
        top: Math.round(parseFloat(getComputedStyle(el).paddingTop)),
        darkMatches: bg !== "rgba(0, 0, 0, 0)" && bg !== "rgb(255, 255, 255)",
      };
    })()`);

    // Pairing screen (portrait 3-button and landscape 3-button).
    await window.loadFile(join(dir, "pairing.html"));
    const measurePairing = async (width: number, height: number, insets: Insets) => {
      window.setContentSize(width, height);
      await page.executeJavaScript(APPLY(insets));
      await page.executeJavaScript(`(() => {
        document.querySelector("main").hidden = false;
        document.querySelector("#pair").hidden = false;
        document.querySelector("#scanner").hidden = true;
      })()`);
      await frame();
      await frame();
      const mainMetrics = await page.executeJavaScript(`(() => {
        const m = document.querySelector("main").getBoundingClientRect();
        const cs = getComputedStyle(document.body);
        return {
          bodyPaddingBottom: Math.round(parseFloat(cs.paddingBottom)),
          mainTop: Math.round(m.top),
          mainLeft: Math.round(m.left),
          mainRight: Math.round(m.right),
        };
      })()`);
      await page.executeJavaScript(`(() => {
        document.querySelector("main").hidden = true;
        document.querySelector("#scanner").hidden = false;
        document.querySelector("#scanner p").style.width = "100%";
      })()`);
      await frame();
      await frame();
      const scannerMetrics = await page.executeJavaScript(`(() => {
        const s = document.querySelector("#scanner").getBoundingClientRect();
        const p = document.querySelector("#scanner p").getBoundingClientRect();
        const a = document.querySelector(".scanner-actions").getBoundingClientRect();
        return {
          scanner: { top: Math.round(s.top), left: Math.round(s.left), right: Math.round(s.right), bottom: Math.round(s.bottom) },
          scannerPromptTop: Math.round(p.top),
          scannerLeft: Math.round(p.left),
          scannerRight: Math.round(p.right),
          scannerActionsBottom: Math.round(a.bottom),
        };
      })()`);
      return { ...mainMetrics, ...scannerMetrics };
    };
    const pairingPortrait = await measurePairing(360, 800, {
      top: 26,
      right: 0,
      bottom: 48,
      left: 0,
    });
    const pairingLandscape = await measurePairing(800, 360, {
      top: 24,
      right: 48,
      bottom: 0,
      left: 26,
    });
    window.setContentSize(800, 156);
    await page.executeJavaScript(APPLY({ top: 24, right: 48, bottom: 0, left: 26 }));
    await page.executeJavaScript(`(() => {
      document.querySelector("main").hidden = false;
      document.querySelector("#pair").hidden = true;
      document.querySelector("#paste-form").hidden = false;
      document.querySelector("#scanner").hidden = true;
      document.querySelector("#said").textContent =
        "On your computer, open Settings → Connections and press Pair a phone.";
      document.querySelector("#paste-form input").focus();
      document.querySelector("#paste-form input").scrollIntoView({ block: "end" });
    })()`);
    await frame();
    await frame();
    const pairingLandscapeKeyboard = await page.executeJavaScript(`(() => {
      const m = document.querySelector("main").getBoundingClientRect();
      const h1 = document.querySelector("h1").getBoundingClientRect();
      const hit = document.elementFromPoint(Math.round(h1.left + 20), 12);
      return {
        docScrollTop: Math.round(document.documentElement.scrollTop),
        mainTop: Math.round(m.top),
        statusBarHitTag: hit ? hit.tagName : null,
      };
    })()`);

    const runPhoneScenes = async (htmlName: string) => {
      const phoneWindow = new BrowserWindow({
        show: true,
        width: 360,
        height: 780,
        useContentSize: true,
        frame: false,
        webPreferences: { backgroundThrottling: false },
      });
      const web = phoneWindow.webContents;
      try {
        await phoneWindow.loadFile(join(dir, htmlName));
        web.debugger.attach("1.3");
        await web.debugger.sendCommand("Emulation.setTouchEmulationEnabled", {
          enabled: true,
          maxTouchPoints: 5,
        });
        const scenes = await web.executeJavaScript("window.scenes()");
        const sized: unknown[] = [];
        for (;;) {
          const size = await web.executeJavaScript("window.wants?.shift()");
          if (!size) break;
          const [width, height, , scale] = size;
          if (scale)
            await web.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
              width,
              height,
              deviceScaleFactor: scale,
              mobile: true,
            });
          else phoneWindow.setContentSize(width, height);
          sized.push(await web.executeJavaScript(`window.sized(...${JSON.stringify(size)})`));
        }
        return { ...scenes, sized };
      } finally {
        phoneWindow.destroy();
      }
    };
    const compactKeyboard = await runPhoneScenes("compact-keyboard.html");
    const phoneMenus = await runPhoneScenes("phone-menus.html");

    process.stdout.write(
      `INSETS ${JSON.stringify({
        portrait3,
        portraitKeyboard,
        portraitGestures,
        landscapeLeft,
        landscapeRight,
        landscapeKeyboard,
        landscapeKeyboardShort,
        landscapeKeyboardTall,
        startup,
        pairingPortrait,
        pairingLandscape,
        pairingLandscapeKeyboard,
        compactKeyboard,
        phoneMenus,
      })}\n`,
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
