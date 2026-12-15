import { join } from "node:path";
import { app, BrowserWindow } from "electron";
import { pageZoom, systemButtonsHeight } from "../../../src/renderer/title-row.ts";
import { appearanceSnapshot } from "../../appearance-fixture.ts";

const CHOOSER_EMPTY = "/home/person/Documents/projects/matter-agents/tmp/proof-look-y/repos/hello";

// Electron exits without draining Node's queued pipe writes; acknowledge each write first.
const write = (stream: NodeJS.WriteStream, value: string) =>
  new Promise<void>((done, fail) => stream.write(value, (error) => (error ? fail(error) : done())));

app.whenReady().then(async () => {
  let exitCode = 0;
  const fixtureDir = process.env.PARTS_FIXTURE ?? "";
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
      try {
        const frame = await contents.capturePage({ x: 2, y: 2, width: 1, height: 1 });
        const [blue = 0, green = 0, red = 0] = frame.toBitmap();
        if (
          expected
            ? green > red + 100 && green > blue + 100
            : red > green + 100 && blue > green + 100
        )
          return;
      } catch (error) {
        // Native resize/zoom can briefly invalidate Viz's copy-output surface on headless Xvfb.
        if (!String(error).includes("UnknownVizError")) throw error;
      }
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
    await window.loadFile(join(fixtureDir, "page.html"));
    const palettes = appearanceSnapshot().themes.map((theme) => theme.palette);

    // 1) Waiting-line and card arrows + Later real presses.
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

    // 2) Coarse search Clear 40px hit target under touch emulation.
    window.webContents.setZoomFactor(1);
    window.setContentSize(360, 780);
    await window.webContents.executeJavaScript("window.atSize(360, 780)");
    window.webContents.debugger.attach("1.3");
    await window.webContents.debugger.sendCommand("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 5,
    });
    await window.webContents.executeJavaScript("new Promise(r => requestAnimationFrame(r))");
    const fingerTargets = await window.webContents.executeJavaScript("window.readFingerTargets()");
    await window.webContents.debugger.sendCommand("Emulation.setTouchEmulationEnabled", {
      enabled: false,
    });
    window.webContents.debugger.detach();

    // 3) Real pointer hover + click across header controls, tabs, mark and chip.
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
          pointers.push({
            density,
            mac,
            floating,
            layout,
            nativeWidth: width,
            scene,
            headers: scene.fit.headers,
            controls: results,
          });
        }
      }
    }
    await window.webContents.executeJavaScript("window.clearRowWorkspace()");

    // 4) Real presses on narrowest tabs (7) + unselected close hover reveal (2).
    const paneTabs = [];
    for (const density of ["comfortable", "compact"] as const) {
      const zoom = pageZoom(density);
      window.webContents.setZoomFactor(zoom);
      for (const [width, layout, count] of [
        [1440, "tiles", 7],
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
    window.hide();

    // 5) Real press just below native window buttons.
    const belowNative = [];
    if (process.platform !== "darwin") {
      const native = new BrowserWindow({
        width: 980,
        height: 700,
        useContentSize: true,
        titleBarStyle: "hidden",
        titleBarOverlay: { height: systemButtonsHeight(1) },
        webPreferences: { backgroundThrottling: false },
      });
      try {
        await native.loadFile(join(fixtureDir, "page.html"));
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

    // 6) Fullscreen page view + guest focus preemption.
    const viewer = new BrowserWindow({
      show: true,
      frame: false,
      width: 1000,
      height: 700,
      webPreferences: { backgroundThrottling: false, webviewTag: true },
    });
    let pageView: Record<string, unknown>;
    try {
      await viewer.loadFile(join(fixtureDir, "page-view.html"));
      await viewer.webContents.executeJavaScript("window.drawPageView()");
      const press = async (label: string) => {
        const at = await viewer.webContents.executeJavaScript(
          `window.pageViewPoint(${JSON.stringify(label)})`,
        );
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
      viewer.webContents.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
      viewer.webContents.sendInputEvent({ type: "char", keyCode: "\r" });
      viewer.webContents.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
      const again = await viewer.webContents.executeJavaScript("window.pageViewState(false)");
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

    // 7) Remote-folder chooser geometry (formerly chooser-layout).
    let chooser: unknown;
    {
      const w = new BrowserWindow({
        width: 1440,
        height: 960,
        show: true,
        webPreferences: { contextIsolation: true, sandbox: true },
      });
      const page = w.webContents;
      const until = (expr: string) =>
        page.executeJavaScript(`new Promise((done) => {
          const at = () => (${expr}) ? done() : requestAnimationFrame(at);
          at();
        })`);
      const readChooser = () =>
        page.executeJavaScript(`(() => {
          const box = (element) => {
            const { left, top, width, height } = element.getBoundingClientRect();
            return { left, top, width, height };
          };
          const sheet = document.querySelector('.chooser-sheet');
          if (!sheet) return null;
          const up = [...sheet.querySelectorAll('button')].find((button) => button.textContent === 'Up');
          const choose = [...sheet.querySelectorAll('button')].find((button) => button.textContent === 'Choose');
          const path = sheet.querySelector('input[aria-label="Path"]');
          const hidden = sheet.querySelector('.chooser-hidden');
          const toggle = sheet.querySelector('[role="switch"]');
          return {
            sheet: box(sheet),
            up: box(up),
            choose: box(choose),
            folder: sheet.querySelector('ul').getAttribute('aria-label'),
            path: { value: path.value, end: path.scrollLeft >= path.scrollWidth - path.clientWidth - 1, cut: path.scrollWidth > path.clientWidth },
            hidden: hidden && { words: hidden.textContent, holds: hidden.contains(toggle), shown: box(hidden).width > box(toggle).width },
            toggle: toggle.getAttribute('aria-label'),
          };
        })()`);
      try {
        await w.loadFile(join(fixtureDir, "chooser/index.html"));
        await until(
          "document.querySelectorAll('.chooser-row').length === 20 && document.getAnimations().length === 0",
        );
        const full = await readChooser();
        await page.executeJavaScript(`(() => {
          const field = document.querySelector('input[aria-label="Path"]');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(CHOOSER_EMPTY)});
          field.dispatchEvent(new Event('input', { bubbles: true }));
          field.form.requestSubmit();
        })()`);
        await until("document.querySelector('.chooser-empty')");
        const emptied = await readChooser();
        const x = Math.round(full.up.left + full.up.width / 2);
        const y = Math.round(full.up.top + full.up.height / 2);
        page.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
        page.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
        await until(
          `!document.querySelector('.chooser-sheet') || document.querySelector('.chooser-sheet ul').getAttribute('aria-label') !== ${JSON.stringify(CHOOSER_EMPTY)}`,
        );
        await until(
          "!document.querySelector('.chooser-sheet') || document.querySelector('.chooser-row')",
        );
        const pressed = await readChooser();
        const answered = await page.executeJavaScript("document.body.dataset.answered ?? null");
        chooser = { full, emptied, pressed, answered };
      } finally {
        w.destroy();
      }
    }

    // 8) Held items' chips: side by side, wrapping when narrow; a real press opens a
    // chip's peek, Tab reaches a chip; a call's card's way out at its row's end.
    let heldCards: unknown;
    {
      const w = new BrowserWindow({
        width: 900,
        height: 600,
        show: true,
        webPreferences: { contextIsolation: true, sandbox: true },
      });
      const READ_HELD = `{
        const box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); };
        const chips = (label) => [...document.querySelectorAll('[aria-label="' + label + '"] > li')].map(box);
        const apart = (boxes) => boxes.every((a, i) => boxes.every((b, j) => i === j || a[0] + a[2] <= b[0] || b[0] + b[2] <= a[0] || a[1] + a[3] <= b[1] || b[1] + b[3] <= a[1]));
        ({
          sent: chips("Sent"),
          sentEnd: Math.round(document.querySelector('[aria-label="Sent"]').getBoundingClientRect().right),
          narrow: chips("Sent, narrow"),
          narrowBox: box(document.querySelector('[aria-label="Sent, narrow"]')),
          apart: apart(chips("States")) && apart(chips("Sent")) && apart(chips("Sent, narrow")),
          rows: Object.fromEntries(["ltr", "rtl"].map((dir) => {
            const row = document.querySelector('[data-row="' + dir + '"] .conversation-tool');
            const step = row.querySelector(".conversation-tool-row").getBoundingClientRect();
            const title = row.querySelector(".conversation-tool-title").getBoundingClientRect();
            const open = row.querySelector(".conversation-tool-open").getBoundingClientRect();
            return [dir, {
              inRow: open.left >= step.left && open.right <= step.right && open.top >= step.top && open.bottom <= step.bottom,
              clear: dir === "ltr" ? open.left >= title.right : open.right <= title.left,
              atEnd: dir === "ltr" ? step.right - open.right <= 4 : open.left - step.left <= 4,
            }];
          })),
          peek: (() => {
            const peek = document.querySelector('[role="dialog"][aria-label="Particle masses"]');
            if (!peek) return null;
            const r = peek.getBoundingClientRect();
            return { inWindow: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight };
          })(),
          pressed: structuredClone(window.pressed),
        });
      }`;
      try {
        await w.loadFile(join(fixtureDir, "held/index.html"));
        const page = w.webContents;
        await page.insertCSS("* { animation: none !important; transition: none !important; }");
        const frame = () => page.executeJavaScript("new Promise(requestAnimationFrame)");
        await page.executeJavaScript(`new Promise((done) => {
          const ready = () =>
            document.querySelectorAll('[aria-label="Sent"] > li').length === 3 &&
            document.querySelector('[data-row="rtl"] .conversation-tool-open')
              ? done()
              : requestAnimationFrame(ready);
          ready();
        })`);
        const readHeld = async () => {
          await frame();
          await frame();
          return page.executeJavaScript(READ_HELD);
        };
        // A key sent reaches the page on its own way, after a script sent
        // after it can already have run: a read straight after the key saw
        // the focus where the key found it. So a key goes once the window
        // has the focus it needs, and is done once the page has its keyup.
        const key = async (keyCode: string) => {
          w.focus();
          await page.executeJavaScript(`new Promise((done) => {
            const focused = () => (document.hasFocus() ? done() : requestAnimationFrame(focused));
            focused();
          })`);
          await page.executeJavaScript(`void (window.keyLanded = new Promise((done) =>
            addEventListener("keyup", function landed(e) {
              if (e.key !== ${JSON.stringify(keyCode)}) return;
              removeEventListener("keyup", landed, true);
              done();
            }, true)))`);
          page.sendInputEvent({ type: "keyDown", keyCode });
          page.sendInputEvent({ type: "keyUp", keyCode });
          await page.executeJavaScript("window.keyLanded");
        };
        await frame();
        const rest = await readHeld();
        const chip = await page.executeJavaScript(`{
          const r = document.querySelector('[aria-label="Sent"] > li:first-child button').getBoundingClientRect();
          ({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
        }`);
        w.focus();
        page.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...chip });
        page.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...chip });
        const peeked = await readHeld();
        await key("Escape");
        const closed = await readHeld();
        // What the page saw from here on, in order, so a failure says where focus went and why.
        await page.executeJavaScript(`{
          const said = (e) => e ? { tag: e.tagName.toLowerCase(), className: String(e.className), text: (e.getAttribute("aria-label") ?? e.textContent ?? "").trim().slice(0, 60) } : null;
          window.focusSeen = [];
          for (const type of ["keydown", "keyup", "focusin", "focusout"])
            window.addEventListener(type, (e) => window.focusSeen.push({ type, key: e.key, target: said(e.target) }), true);
          window.focusSaid = said;
          [...document.querySelectorAll("button")].find((b) => b.textContent === "Before the items").focus();
        }`);
        await key("Tab");
        const focus = await page.executeJavaScript(`{
          const first = document.querySelector('[aria-label="Sent"] > li:first-child');
          const chip = first?.querySelector("button");
          const r = chip?.getBoundingClientRect();
          ({
            onChip: document.activeElement?.closest('[aria-label="Sent"] > li') === first,
            active: window.focusSaid(document.activeElement),
            chip: chip ? { visible: r.width > 0 && r.height > 0 && chip.checkVisibility(), tabIndex: chip.tabIndex, disabled: chip.disabled } : null,
            pageFocused: document.hasFocus(),
            seen: window.focusSeen,
          });
        }`);
        heldCards = { rest, peeked, closed, focus };
      } finally {
        w.destroy();
      }
    }

    // 9) Multi-question & approval card wheel-scroll and focus-into-view (formerly question-room).
    let questionRoom: unknown;
    {
      const w = new BrowserWindow({
        width: 1700,
        height: 980,
        show: true,
        webPreferences: { contextIsolation: true, sandbox: true },
      });
      const MEASURE_QUESTION = `(() => {
        const of = (id) => {
          const room = document.getElementById(id).getBoundingClientRect();
          const card = document.querySelector("#" + id + " .conversation-pending").getBoundingClientRect();
          const body = document.querySelector("#" + id + " .question-body");
          const b = body.getBoundingClientRect();
          const inRoom = (r) => r.top >= room.top - 0.5 && r.bottom <= room.bottom + 0.5;
          const decline = document.querySelector("#" + id + " button[aria-label=Decline]").getBoundingClientRect();
          const send = document.querySelector("#" + id + " .question-actions button")?.getBoundingClientRect();
          return {
            height: Math.round(card.height),
            cardInRoom: card.top >= room.top - 0.5,
            declineInRoom: inRoom(decline),
            sendInRoom: send ? inRoom(send) && send.top >= b.bottom - 0.5 : null,
            scrolls: body.scrollHeight > body.clientHeight + 1,
            scrollTop: Math.round(body.scrollTop),
            middle: { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) },
          };
        };
        const approval = () => {
          const room = document.getElementById("approval").getBoundingClientRect();
          const card = document.querySelector("#approval .conversation-pending").getBoundingClientRect();
          const answers = [...document.querySelectorAll("#approval button")]
            .filter((b) => ["Allow", "Decline"].includes(b.textContent.trim()))
            .map((b) => b.getBoundingClientRect());
          return {
            cardInRoom: card.top >= room.top - 0.5,
            answersInRoom: answers.length === 2 && answers.every((r) => r.top >= room.top && r.bottom <= room.bottom),
          };
        };
        return { three: of("three"), one: of("one"), oneTall: of("one-tall"), approval: approval() };
      })()`;
      try {
        await w.loadFile(join(fixtureDir, "question/index.html"));
        const page = w.webContents;
        await page.insertCSS("* { animation: none !important; transition: none !important; }");
        const frame = () => page.executeJavaScript("new Promise(requestAnimationFrame)");
        await frame();
        await frame();
        await page.executeJavaScript(
          `[...document.querySelectorAll("#approval button")].find((b) => b.textContent.startsWith("Details")).click()`,
        );
        await frame();
        const before = await page.executeJavaScript(MEASURE_QUESTION);
        const { x, y } = before.three.middle;
        page.sendInputEvent({ type: "mouseMove", x, y });
        page.sendInputEvent({ type: "mouseWheel", x, y, deltaX: 0, deltaY: -240 });
        for (let wait = 0; wait < 10; wait += 1) await frame();
        const wheeled = await page.executeJavaScript(MEASURE_QUESTION);
        await page.executeJavaScript(
          `document.querySelector("#three .question-body").scrollTop = 0`,
        );
        const focused = await page.executeJavaScript(`(() => {
          const rows = document.querySelectorAll("#three .question-row");
          const last = rows[rows.length - 1];
          last.focus();
          const r = last.getBoundingClientRect();
          const b = document.querySelector("#three .question-body").getBoundingClientRect();
          return { inView: r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5 };
        })()`);
        questionRoom = { before, wheeled, focused };
      } finally {
        w.destroy();
      }
    }

    // 10) Head's More menu clickable over ModalBackdrop sheet (formerly sheet-head).
    let sheetHead: unknown;
    {
      const w = new BrowserWindow({
        show: true,
        width: 390,
        height: 844,
        useContentSize: true,
        frame: false,
        webPreferences: { backgroundThrottling: false },
      });
      const web = w.webContents;
      try {
        await w.loadFile(join(fixtureDir, "sheet/index.html"));
        const items = (await web.executeJavaScript("window.opened()")) as {
          label: string;
          x: number;
          y: number;
          hitsItem: boolean;
        }[];
        const about = items.find((item) => item.label?.startsWith("About"));
        if (about) {
          for (const type of ["mouseDown", "mouseUp"] as const)
            web.sendInputEvent({ type, x: about.x, y: about.y, button: "left", clickCount: 1 });
        }
        const after = await web.executeJavaScript("window.after()");
        sheetHead = { items, after };
      } finally {
        w.destroy();
      }
    }

    await write(
      process.stdout,
      `${JSON.stringify({ chipControls, paneTabs, belowNative, fingerTargets, pointers, pageView, chooser, heldCards, questionRoom, sheetHead })}\n`,
    );
  } catch (error) {
    exitCode = 1;
    await write(
      process.stderr,
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
  } finally {
    window.destroy();
    app.exit(exitCode);
  }
});
