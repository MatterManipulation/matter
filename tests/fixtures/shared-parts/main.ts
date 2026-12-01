import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { app, BrowserWindow } from "electron";
import { pageZoom, systemButtonsHeight } from "../../../src/renderer/title-row.ts";
import { appearanceSnapshot } from "../../appearance-fixture.ts";

// A computer's name and a window's place as long as people give them.
const LONG_COMPUTER = "Studio MacBook Pro in the back room";
const LONG_PLACE = "Answer in two words: which computer are you on?";
/** The name the fifth walk gave the other computer. */
const WALK_COMPUTER = "studio in the back room by the window";

// Electron exits without draining Node’s queued pipe writes; acknowledge each write first.
const write = (stream: NodeJS.WriteStream, value: string) =>
  new Promise<void>((done, fail) => stream.write(value, (error) => (error ? fail(error) : done())));
app.whenReady().then(async () => {
  let exitCode = 0;
  // DOM rectangles can precede native hit regions. Read the changed pixel
  // from the compositor itself: a frame subscription can miss its one paint
  // across native resize/zoom, leaving a visible signal with no callback.
  const signals = new WeakMap<Electron.WebContents, boolean>();
  const painted = async (contents: Electron.WebContents) => {
    const expected = !signals.get(contents);
    signals.set(contents, expected);
    await contents.executeJavaScript(`(() => {
      let signal = document.getElementById("frame-signal");
      if (!signal) {
        signal = document.body.appendChild(document.createElement("div"));
        signal.id = "frame-signal";
        signal.style.cssText = "position:fixed;left:0;top:0;width:8px;height:8px;z-index:2147483647;pointer-events:none";
      }
      signal.style.background = "${expected ? "#00ff00" : "#ff00ff"}";
    })()`);
    for (;;) {
      const frame = await contents.capturePage({ x: 2, y: 2, width: 1, height: 1 });
      const [blue = 0, green = 0, red = 0] = frame.toBitmap();
      if (
        expected ? green > red + 100 && green > blue + 100 : red > green + 100 && blue > green + 100
      )
        return;
      await contents.executeJavaScript("new Promise(done => requestAnimationFrame(() => done()))");
    }
  };
  const window = new BrowserWindow({
    show: true,
    frame: false,
    width: 1000,
    height: 700,
    webPreferences: { backgroundThrottling: false },
  });
  try {
    await window.loadFile(join(process.env.PARTS_FIXTURE ?? "", "page.html"));
    window.webContents.setZoomFactor(1);
    await window.webContents.executeJavaScript("window.atSize(1000, 700)");
    const drawn = await window.webContents.executeJavaScript("window.draw()");
    const palettes = appearanceSnapshot().themes.map((theme) => theme.palette);
    const chipControls = [];
    for (const density of ["comfortable", "compact"] as const) {
      const zoom = pageZoom(density);
      window.webContents.setZoomFactor(zoom);
      window.setContentSize(1440, 700);
      await window.webContents.executeJavaScript(`window.atSize(${1440 / zoom}, ${700 / zoom})`);
      for (const card of [false, true]) {
        await window.webContents.executeJavaScript(`window.drawChipControls(${card})`);
        const controls = [];
        for (const label of ["Next request", "Previous request", "Later"]) {
          await painted(window.webContents);
          const point = await window.webContents.executeJavaScript(
            `window.chipPoint(${JSON.stringify(label)})`,
          );
          // A DOM hit can still lie in the OS window's drag region.
          if (point.region !== "no-drag") {
            controls.push({ label, ...point, pressed: null });
            continue;
          }
          const position = { x: Math.round(point.x * zoom), y: Math.round(point.y * zoom) };
          window.webContents.sendInputEvent({ type: "mouseMove", ...position });
          window.webContents.sendInputEvent({
            type: "mouseDown",
            button: "left",
            clickCount: 1,
            ...position,
          });
          window.webContents.sendInputEvent({
            type: "mouseUp",
            button: "left",
            clickCount: 1,
            ...position,
          });
          const pressed = await window.webContents.executeJavaScript(
            `window.chipPressed(${JSON.stringify(label)})`,
          );
          controls.push({ label, ...point, pressed });
        }
        chipControls.push({ density, card, controls });
        await window.webContents.executeJavaScript("window.clearChipControls()");
      }
    }
    window.webContents.setZoomFactor(1);
    window.setContentSize(1000, 700);
    await window.webContents.executeJavaScript("window.atSize(1000, 700)");
    const wideTitleRow = await window.webContents.executeJavaScript(
      `window.drawTitleRow(${JSON.stringify(palettes)})`,
    );
    window.setContentSize(360, 700);
    await window.webContents.executeJavaScript("window.atSize(360, 700)");
    const titleRow = await window.webContents.executeJavaScript(
      `window.drawTitleRow(${JSON.stringify(palettes)})`,
    );
    const workspaces = [];
    for (const [width, mac, floating] of [
      [980, true, false],
      [962, true, false],
      [963, true, false],
      [360, false, false],
      [1440, true, false],
      [980, true, true],
    ] as const) {
      window.setContentSize(width, 700);
      await window.webContents.executeJavaScript(`window.atSize(${width}, 700)`);
      for (const palette of palettes)
        for (const waiting of [false, true]) {
          workspaces.push(
            await window.webContents.executeJavaScript(
              `window.drawRowWorkspace(${JSON.stringify(palette)}, ${mac}, ${floating}, ${waiting})`,
            ),
          );
          if (process.env.TOP_ROW_SHOTS)
            await writeFile(
              join(
                process.env.TOP_ROW_SHOTS,
                `${width}-${palette.mode}-${floating ? "floating" : "tiled"}-${waiting ? "waiting" : "install"}.png`,
              ),
              (await window.webContents.capturePage()).toPNG(),
            );
        }
    }
    const words = [];
    for (const density of ["comfortable", "compact"] as const) {
      const zoom = pageZoom(density);
      window.webContents.setZoomFactor(zoom);
      window.setContentSize(1440, 700);
      await window.webContents.executeJavaScript(`window.atSize(${1440 / zoom}, ${700 / zoom})`);
      for (const mode of [
        "title",
        "chip",
        "floor",
        "narrow",
        "none",
        "card",
        "install",
        "long-who",
      ] as const) {
        await window.webContents.executeJavaScript(`window.drawRowWords("${mode}")`);
        await painted(window.webContents);
        words.push({
          density,
          mode,
          ...(await window.webContents.executeJavaScript("window.readRowWords()")),
        });
      }
    }
    await window.webContents.executeJavaScript("window.clearRowWords()");
    // A phone in hand: the page draws one window, its head the title row,
    // under a finger (touch emulated, so the page's pointer is coarse).
    window.webContents.setZoomFactor(1);
    window.setContentSize(360, 780);
    await window.webContents.executeJavaScript("window.atSize(360, 780)");
    window.webContents.debugger.attach("1.3");
    await window.webContents.debugger.sendCommand("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 5,
    });
    await window.webContents.executeJavaScript("window.drawCompactHead()");
    await painted(window.webContents);
    const compactHead = await window.webContents.executeJavaScript("window.readCompactHead()");
    const fingerTargets = await window.webContents.executeJavaScript("window.readFingerTargets()");
    const smallReaches = await window.webContents.executeJavaScript("window.readSmallReaches()");
    const targetsTogether = await window.webContents.executeJavaScript(
      "window.readTargetsTogether()",
    );
    // The pill at each width, at its fullest and plain, a long place and a short one.
    const pills = [];
    for (const [width, height, on, plain, short] of [
      [320, 640, "Mac", false, false],
      [320, 640, "", true, false],
      [360, 780, LONG_COMPUTER, false, false],
      [360, 780, "", true, false],
      [360, 780, "", true, true],
      [412, 915, "Mac", false, false],
      [412, 915, "", true, true],
      [800, 360, LONG_COMPUTER, false, false],
    ] as const) {
      window.setContentSize(width, height);
      await window.webContents.executeJavaScript(`window.atSize(${width}, ${height})`);
      await window.webContents.executeJavaScript(
        `window.drawCompactHead(${JSON.stringify(on)}, ${plain}, ${short})`,
      );
      await painted(window.webContents);
      pills.push({
        on,
        plain,
        short,
        ...(await window.webContents.executeJavaScript("window.readCompactHead()")),
      });
    }
    await window.webContents.debugger.sendCommand("Emulation.setTouchEmulationEnabled", {
      enabled: false,
    });
    window.webContents.debugger.detach();
    // Under a mouse, a narrow window of Matter's own on a long title.
    window.setContentSize(420, 700);
    await window.webContents.executeJavaScript("window.atSize(420, 700)");
    await window.webContents.executeJavaScript('window.drawCompactHead("", true, false)');
    await painted(window.webContents);
    const mousePill = await window.webContents.executeJavaScript("window.readCompactHead()");
    // Two computers on the desktop: a 466 px pane of two windows of one quark.
    window.setContentSize(1440, 700);
    await window.webContents.executeJavaScript("window.atSize(1440, 700)");
    await window.webContents.executeJavaScript("window.drawComputerTabs()");
    await painted(window.webContents);
    const computerTabs = await window.webContents.executeJavaScript("window.readComputerTabs()");
    await window.webContents.executeJavaScript(
      `window.drawComputerTabs(${JSON.stringify(LONG_PLACE)}, ${JSON.stringify(LONG_COMPUTER)})`,
    );
    await painted(window.webContents);
    const longComputerTabs = await window.webContents.executeJavaScript(
      "window.readComputerTabs()",
    );
    await window.webContents.executeJavaScript(
      `window.drawComputerTabs(${JSON.stringify(LONG_PLACE)}, ${JSON.stringify(LONG_COMPUTER)}, true)`,
    );
    await painted(window.webContents);
    const longComputerHead = await window.webContents.executeJavaScript(
      "window.readComputerTabs()",
    );
    // One window alone, a short place beside a long computer's name, and a
    // quark's name wider than 8em beside it.
    const loneHeads = [];
    for (const [quark, place] of [
      ["Terminal", "Home"],
      ["Riverside Field Guide Atlas", "Home"],
    ] as const) {
      await window.webContents.executeJavaScript(
        `window.drawComputerTabs(${JSON.stringify(place)}, ${JSON.stringify(LONG_COMPUTER)}, true, 0, 466, ${JSON.stringify(quark)})`,
      );
      await painted(window.webContents);
      loneHeads.push({
        quark,
        ...(await window.webContents.executeJavaScript("window.readComputerTabs()")),
      });
    }
    // Eleven windows in the 466 pane, the one in front on the long-named
    // computer; then six and eleven in a wide pane, where all of them fit.
    const crowdedTabs = [];
    for (const [place, on, more, width] of [
      ["Studio notes", LONG_COMPUTER, 9, 466],
      ["Notes", "Studio", 4, 1200],
      ["Notes", "Studio", 9, 1400],
    ] as const) {
      await window.webContents.executeJavaScript(
        `window.drawComputerTabs(${JSON.stringify(place)}, ${JSON.stringify(on)}, false, ${more}, ${width})`,
      );
      await painted(window.webContents);
      crowdedTabs.push({
        count: more + 2,
        width,
        ...(await window.webContents.executeJavaScript("window.readComputerTabs()")),
      });
    }
    // A 590 pane, half of the 1440 desktop, of two, three and five tabs: the
    // one in front a project on Studio, the others Code on the long-named
    // computer and on Studio, each saying its computer.
    const halfPaneTabs = [];
    for (const more of [0, 1, 3]) {
      await window.webContents.executeJavaScript(
        `window.drawComputerTabs("Studio site", "Studio", false, ${more}, 590, "Projects", ${JSON.stringify(WALK_COMPUTER)})`,
      );
      await painted(window.webContents);
      halfPaneTabs.push({
        count: more + 2,
        ...(await window.webContents.executeJavaScript("window.readComputerTabs()")),
      });
    }
    // Every tab a Terminal at one place, by turns on two computers: the walk's
    // pane of two, and strips crowded past their words.
    const alikeTabs = [];
    for (const [more, width] of [
      [0, 466],
      [1, 466],
      [4, 590],
      [9, 466],
    ] as const) {
      await window.webContents.executeJavaScript(
        `window.drawComputerTabs("Home", "Studio", false, ${more}, ${width}, "Terminal", undefined, true)`,
      );
      await painted(window.webContents);
      alikeTabs.push({
        count: more + 2,
        ...(await window.webContents.executeJavaScript("window.readComputerTabs()")),
      });
    }
    const pointers = [];
    for (const density of ["comfortable", "compact"] as const) {
      const zoom = pageZoom(density);
      window.webContents.setZoomFactor(zoom);
      for (const [width, mac, floating, layout] of [
        [1440, true, false, "threeColumns"],
        [1440, false, false, "threeColumns"],
        [980, true, false, "threeColumns"],
        [980, true, false, "grid"],
        [360, false, false, "threeColumns"],
        [980, true, true, "floating"],
      ] as const) {
        window.setContentSize(width, 700);
        await window.webContents.executeJavaScript(`window.atSize(${width / zoom}, ${700 / zoom})`);
        for (const waiting of width === 980 && !floating ? [false] : [false, true]) {
          const scene = await window.webContents.executeJavaScript(
            `window.drawRowWorkspace(${JSON.stringify(palettes[0])}, ${mac}, ${floating}, ${waiting}, "${density}", true, "${layout}")`,
          );
          await painted(window.webContents);
          const controls = await window.webContents.executeJavaScript("window.rowControls()");
          const results = [];
          for (const [index, control] of controls.entries()) {
            const point = await window.webContents.executeJavaScript(`window.rowPoint(${index})`);
            await painted(window.webContents);
            const position = { x: Math.round(point.x * zoom), y: Math.round(point.y * zoom) };
            window.webContents.sendInputEvent({ type: "mouseMove", ...position });
            const hover = await window.webContents.executeJavaScript(`window.rowHover(${index})`);
            window.webContents.sendInputEvent({
              type: "mouseDown",
              button: "left",
              clickCount: 1,
              ...position,
            });
            window.webContents.sendInputEvent({
              type: "mouseUp",
              button: "left",
              clickCount: 1,
              ...position,
            });
            const press = await window.webContents.executeJavaScript(`window.rowPress(${index})`);
            results.push({ ...control, ...point, hover, ...press });
          }
          await window.webContents.executeJavaScript("window.rowFocusReady()");
          window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Tab" });
          window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Tab" });
          const focus = await window.webContents.executeJavaScript("window.rowFocus()");
          pointers.push({
            density,
            mac,
            floating,
            layout,
            nativeWidth: width,
            scene,
            focus,
            headers: scene.fit.headers,
            controls: results,
          });
        }
      }
    }
    await window.webContents.executeJavaScript("window.clearRowWorkspace()");
    const paneTabs = [];
    for (const density of ["comfortable", "compact"] as const) {
      const zoom = pageZoom(density);
      window.webContents.setZoomFactor(zoom);
      for (const [width, layout, count] of [
        [1440, "tiles", 7],
        [980, "threeColumns", 3],
        [1440, "threeColumns", 3],
        [980, "threeColumns", 12],
        [1440, "columns", 2],
      ] as const) {
        window.setContentSize(width, 700);
        await window.webContents.executeJavaScript(`window.atSize(${width / zoom}, ${700 / zoom})`);
        const draw = () =>
          window.webContents.executeJavaScript(`window.drawPaneTabs("${layout}", ${count})`);
        await draw();
        await painted(window.webContents);
        const before = await window.webContents.executeJavaScript("window.readPaneTabs()");
        const presses = [];
        for (let index = 0; index < (count === 7 ? count - 1 : 0); index++) {
          if (index > 0) {
            await draw();
            await painted(window.webContents);
          }
          const point = await window.webContents.executeJavaScript(
            `window.paneTabPoint(${index}, false)`,
          );
          if (!point.inStrip) {
            presses.push({
              index,
              point,
              after: {
                trusted: false,
                ...(await window.webContents.executeJavaScript("window.readPaneTabs()")),
              },
            });
            continue;
          }
          const position = { x: Math.round(point.x * zoom), y: Math.round(point.y * zoom) };
          window.webContents.sendInputEvent({ type: "mouseMove", ...position });
          window.webContents.sendInputEvent({
            type: "mouseDown",
            button: "left",
            clickCount: 1,
            ...position,
          });
          window.webContents.sendInputEvent({
            type: "mouseUp",
            button: "left",
            clickCount: 1,
            ...position,
          });
          presses.push({
            index,
            point,
            after: await window.webContents.executeJavaScript("window.paneTabPress()"),
          });
        }
        if (count === 7) {
          await draw();
          await painted(window.webContents);
        }
        const beforeClose = await window.webContents.executeJavaScript("window.readPaneTabs()");
        const point = await window.webContents.executeJavaScript(
          `window.paneTabPoint(${count === 2 ? 1 : before.tabs.findIndex((tab: { selected: boolean }) => tab.selected)}, true)`,
        );
        const position = { x: Math.round(point.x * zoom), y: Math.round(point.y * zoom) };
        window.webContents.sendInputEvent({ type: "mouseMove", ...position });
        if (count === 2) await painted(window.webContents);
        const hovered = await window.webContents.executeJavaScript("window.readPaneTabs()");
        window.webContents.sendInputEvent({
          type: "mouseDown",
          button: "left",
          clickCount: 1,
          ...position,
        });
        window.webContents.sendInputEvent({
          type: "mouseUp",
          button: "left",
          clickCount: 1,
          ...position,
        });
        paneTabs.push({
          density,
          width,
          layout,
          count,
          before,
          beforeClose,
          hovered,
          presses,
          closed: await window.webContents.executeJavaScript("window.paneTabPress()"),
        });
      }
    }
    await window.webContents.executeJavaScript("window.clearPaneTabs()");
    const belowNative = [];
    if (process.platform !== "darwin") {
      window.hide();
      const native = new BrowserWindow({
        width: 980,
        height: 700,
        useContentSize: true,
        titleBarStyle: "hidden",
        titleBarOverlay: { height: systemButtonsHeight(1) },
        webPreferences: { backgroundThrottling: false },
      });
      try {
        await native.loadFile(join(process.env.PARTS_FIXTURE ?? "", "page.html"));
        for (const density of ["comfortable", "compact"] as const) {
          const zoom = pageZoom(density);
          native.webContents.setZoomFactor(zoom);
          native.setTitleBarOverlay({ height: systemButtonsHeight(zoom) });
          await native.webContents.executeJavaScript(`window.atSize(${980 / zoom}, ${700 / zoom})`);
          const point = await native.webContents.executeJavaScript("window.belowNativePoint()");
          await painted(native.webContents);
          const position = { x: Math.round(point.x * zoom), y: Math.round(point.y * zoom) };
          native.webContents.sendInputEvent({ type: "mouseMove", ...position });
          native.webContents.sendInputEvent({
            type: "mouseDown",
            button: "left",
            clickCount: 1,
            ...position,
          });
          native.webContents.sendInputEvent({
            type: "mouseUp",
            button: "left",
            clickCount: 1,
            ...position,
          });
          belowNative.push({
            density,
            ...point,
            ...(await native.webContents.executeJavaScript("window.belowNativePress()")),
          });
        }
      } finally {
        native.destroy();
      }
    }
    // A page opened full size and put back by real input, in a window of its own.
    const viewer = new BrowserWindow({
      show: true,
      frame: false,
      width: 1000,
      height: 700,
      webPreferences: { backgroundThrottling: false, webviewTag: true },
    });
    let pageView: Record<string, unknown>;
    try {
      await viewer.loadFile(join(process.env.PARTS_FIXTURE ?? "", "page-view.html"));
      await viewer.webContents.executeJavaScript("window.drawPageView()");
      const press = async (label: string) => {
        const at = await viewer.webContents.executeJavaScript(
          `window.pageViewPoint(${JSON.stringify(label)})`,
        );
        // The top layer's dim covers the paint signal while the page is opened: a frame instead.
        await viewer.webContents.executeJavaScript(
          "new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))",
        );
        viewer.webContents.sendInputEvent({ type: "mouseMove", ...at });
        viewer.webContents.sendInputEvent({
          type: "mouseDown",
          button: "left",
          clickCount: 1,
          ...at,
        });
        viewer.webContents.sendInputEvent({
          type: "mouseUp",
          button: "left",
          clickCount: 1,
          ...at,
        });
      };
      await press("Open full size");
      const opened = await viewer.webContents.executeJavaScript("window.pageViewState(true)");
      viewer.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
      viewer.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
      const closed = await viewer.webContents.executeJavaScript("window.pageViewState(false)");
      await press("Open full size");
      await viewer.webContents.executeJavaScript("window.pageViewState(true)");
      // Close has the focus as the page opens: the person's Enter presses it.
      viewer.webContents.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
      viewer.webContents.sendInputEvent({ type: "char", keyCode: "\r" });
      viewer.webContents.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
      const again = await viewer.webContents.executeJavaScript("window.pageViewState(false)");
      // Opened again, the person's keys in its guest: a card that asks
      // arrives, and what they type next is the card's, whichever lands
      // first, the page giving the keys to the card or the frame's own focus.
      const pressInside = async () => {
        const inside = await viewer.webContents.executeJavaScript("window.pageViewFramePoint()");
        viewer.webContents.sendInputEvent({ type: "mouseMove", ...inside });
        for (const type of ["mouseDown", "mouseUp"] as const)
          viewer.webContents.sendInputEvent({ type, button: "left", clickCount: 1, ...inside });
        await viewer.webContents.executeJavaScript(
          'new Promise(done => { const frame = document.querySelector("webview"); const held = () => document.activeElement === frame ? done() : requestAnimationFrame(held); held(); })',
        );
      };
      const typed = async (name: string, key: string, late: boolean) => {
        await pressInside();
        await viewer.webContents.executeJavaScript(
          `window.askArrives(${JSON.stringify(name)}, ${late})`,
        );
        await viewer.webContents.executeJavaScript(`window.asked(${JSON.stringify(name)})`);
        viewer.webContents.sendInputEvent({ type: "keyDown", keyCode: key });
        viewer.webContents.sendInputEvent({ type: "char", keyCode: key });
        viewer.webContents.sendInputEvent({ type: "keyUp", keyCode: key });
        return viewer.webContents.executeJavaScript(
          `new Promise(done => { const read = () => { const state = window.askState(${JSON.stringify(name)}); state.typed ? done(state) : requestAnimationFrame(read); }; setTimeout(() => done(window.askState(${JSON.stringify(name)})), 2000); read(); })`,
        );
      };
      await press("Open full size");
      await viewer.webContents.executeJavaScript("window.pageViewState(true)");
      const arrived = await typed("First", "x", false);
      // The card already there: opening the page again, it stays open.
      await press("Open full size");
      await viewer.webContents.executeJavaScript("window.pageViewState(true)");
      const stays = await viewer.webContents.executeJavaScript(
        'new Promise(done => setTimeout(() => done(window.askState("First")), 300))',
      );
      const late = await typed("Second", "y", true);
      pageView = { opened, closed, again, arrived, stays, late };
    } finally {
      viewer.destroy();
    }
    await write(
      process.stdout,
      `${JSON.stringify({ ...drawn, chipControls, paneTabs, belowNative, words, compactHead, pills, mousePill, fingerTargets, smallReaches, targetsTogether, computerTabs, longComputerTabs, longComputerHead, loneHeads, crowdedTabs, halfPaneTabs, alikeTabs, pointers, titleRow: [...wideTitleRow, ...titleRow], workspaces, pageView })}\n`,
    );
  } catch (error) {
    exitCode = 1;
    await write(process.stderr, `${String(error)}\n`);
  } finally {
    window.destroy();
    app.exit(exitCode);
  }
});
