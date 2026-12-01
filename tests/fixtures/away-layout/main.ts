import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, extname, join } from "node:path";
import { app, BrowserWindow } from "electron";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

const MEASURE = `(() => {
  const win = document.querySelector(".conversation-window")?.getBoundingClientRect();
  const send = document.querySelector(".conversation-send")?.getBoundingClientRect();
  const box = document.querySelector(".conversation-composer")?.getBoundingClientRect();
  const transcript = document.querySelector(".conversation-transcript");
  const room = transcript?.getBoundingClientRect();
  const seen = transcript
    ? [...transcript.querySelectorAll(".conversation-user, .conversation-agent-flow")].some((row) => {
        const r = row.getBoundingClientRect();
        return room && r.bottom > room.top && r.top < room.bottom && r.height > 0;
      })
    : false;
  const status = document.querySelector("[data-away-status]:not([data-leaving])");
  const live = document.querySelector('[aria-live="polite"]')?.textContent ?? "";
  const tryBtn = document.querySelector(".window-pill-try, .away-chrome-try");
  const tryBox = tryBtn?.getBoundingClientRect();
  const header = document.querySelector(".floating-window-header")?.getBoundingClientRect();
  const statusBox = status?.getBoundingClientRect();
  const badgeBox = document.querySelector(".away-chrome-badge")?.getBoundingClientRect();
  const recBox = document.querySelector(".floating-window-recording-over > div")?.getBoundingClientRect();
  const pill = document.querySelector(".window-pill")?.getBoundingClientRect();
  const pillWords = document.querySelector(".window-pill-words")?.getBoundingClientRect();
  const pillAway = document.querySelector(".window-pill-away");
  const workingDots = document.querySelectorAll("[data-away-status]:not([data-leaving]) .matter-working").length;
  const pulseDots = document.querySelectorAll("[data-away-status]:not([data-leaving]) .matter-status-dot[data-pulse]").length;
  return {
    sendInside: !!(win && send && send.top >= win.top && send.bottom <= win.bottom + 0.5),
    transcriptTop: room ? Math.round(room.top * 10) / 10 : null,
    transcriptHeight: room ? Math.round(room.height * 10) / 10 : null,
    boxTop: box ? Math.round(box.top * 10) / 10 : null,
    boxHeight: box ? Math.round(box.height * 10) / 10 : null,
    boxBottom: win && box ? Math.round(win.bottom - box.bottom) : null,
    seen,
    pillLeft: pill ? Math.round(pill.left * 10) / 10 : null,
    pillWidth: pill ? Math.round(pill.width * 10) / 10 : null,
    titleX: pillWords ? Math.round(pillWords.left * 10) / 10 : null,
    pillAwayBg: pillAway ? getComputedStyle(pillAway).backgroundColor : null,
    statusText: status ? status.textContent : null,
    statusState: status?.getAttribute("data-state") ?? null,
    statusWidth: statusBox ? Math.round(statusBox.width * 10) / 10 : null,
    badgeHeight: badgeBox ? Math.round(badgeBox.height * 10) / 10 : null,
    badgeTop: badgeBox ? Math.round(badgeBox.top * 10) / 10 : null,
    statusInsideHeader: !!(
      header &&
      statusBox &&
      statusBox.left >= header.left - 0.5 &&
      statusBox.right <= header.right + 0.5
    ),
    recordingClear: !(recBox && statusBox && recBox.right > statusBox.left + 0.5),
    tryRect: tryBox
      ? {
          width: Math.round(tryBox.width * 10) / 10,
          height: Math.round(tryBox.height * 10) / 10,
          top: Math.round(tryBox.top * 10) / 10,
        }
      : null,
    tryBusy: tryBtn?.getAttribute("aria-busy") === "true",
    workingDots,
    pulseDots,
    live,
    focusedTag: document.activeElement?.tagName ?? null,
    focusedClass: document.activeElement?.className ?? null,
    sideways: document.documentElement.scrollWidth > window.innerWidth + 0.5,
  };
})()`;

const MEASURE_HEADER_COLLISIONS = `(() => {
  const header = document.querySelector(".floating-window-header");
  if (!header) return null;
  const hRect = header.getBoundingClientRect();
  const visible = (el) => {
    if (!el) return false;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const items = [];
  const push = (name, el) => {
    if (!visible(el)) return;
    const r = el.getBoundingClientRect();
    items.push({ name, left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width });
  };
  for (const btn of header.querySelectorAll(":scope > button")) {
    push(btn.getAttribute("aria-label") || btn.className, btn);
  }
  push("titles", header.querySelector(".floating-window-titles"));
  const rec = header.querySelector(".floating-window-recording");
  push("recording", rec);
  push("recording-stop", header.querySelector(".floating-window-recording-stop"));
  const badge = header.querySelector(".away-chrome-badge");
  push("away-badge", badge);
  push("away-try", header.querySelector(".away-chrome-try"));
  const overlaps = [];
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i];
      const b = items[j];
      if (a.right > b.left + 0.5 && b.right > a.left + 0.5 && a.bottom > b.top + 0.5 && b.bottom > a.top + 0.5) {
        overlaps.push([a.name, b.name]);
      }
    }
  }
  const activeTab = header.querySelector('.floating-window-tab[data-selected]');
  const activeRect = activeTab?.getBoundingClientRect();
  const titlesRect = header.querySelector(".floating-window-titles")?.getBoundingClientRect();
  const outOfHeader = items
    .filter((item) => item.left < hRect.left - 0.5 || item.right > hRect.right + 0.5)
    .map((item) => item.name);
  return {
    width: Math.round(hRect.width),
    overlaps,
    outOfHeader,
    badgeWidth: badge && visible(badge) ? Math.round(badge.getBoundingClientRect().width) : null,
    tryVisible: visible(header.querySelector(".away-chrome-try")),
    recWidth: rec && visible(rec) ? Math.round(rec.getBoundingClientRect().width) : null,
    activeTabVisibleWidth:
      activeRect && titlesRect
        ? Math.round(Math.min(activeRect.right, titlesRect.right) - Math.max(activeRect.left, titlesRect.left))
        : 0,
    sideways: document.documentElement.scrollWidth > window.innerWidth + 0.5,
  };
})()`;

const MEASURE_PILL_TRUNCATION = `(() => {
  const pillEl = document.querySelector(".window-pill");
  const pill = pillEl?.getBoundingClientRect();
  const words = document.querySelector(".window-pill-words");
  const place = document.querySelector(".window-pill-place");
  const computer = document.querySelector(".window-pill-computer, .window-pill-title > .matter-computer-mark");
  const away = document.querySelector(".window-pill-away");
  const tryBtn = document.querySelector(".window-pill-try");
  const cut = (el) => (el ? el.scrollWidth > el.clientWidth + 0.5 : false);
  const pieces = [
    ["words", words],
    ["computer", computer],
    ["away", away],
    ["try", tryBtn],
  ]
    .filter(([, el]) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5;
    })
    .map(([name, el]) => {
      const r = el.getBoundingClientRect();
      return { name, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    });
  const intersections = [];
  for (let i = 0; i < pieces.length; i += 1) {
    for (let j = i + 1; j < pieces.length; j += 1) {
      const a = pieces[i];
      const b = pieces[j];
      if (a.right > b.left + 0.5 && b.right > a.left + 0.5 && a.bottom > b.top + 0.5 && b.bottom > a.top + 0.5) {
        intersections.push([a.name, b.name]);
      }
    }
  }
  const tryBox = tryBtn?.getBoundingClientRect();
  const centerHit = tryBox
    ? document.elementFromPoint(tryBox.left + tryBox.width / 2, tryBox.top + tryBox.height / 2)
    : null;
  return {
    width: window.innerWidth,
    pillLeft: pill ? Math.round(pill.left * 10) / 10 : null,
    pillRight: pill ? Math.round(pill.right * 10) / 10 : null,
    pillFits: !!(pill && pill.right <= window.innerWidth - 4 && pill.left >= 8),
    placeVisible: place ? Math.round(place.clientWidth) : 0,
    placeNatural: place ? Math.round(place.scrollWidth) : 0,
    placeCut: cut(place),
    computerCut: cut(computer),
    dotOnly: away?.hasAttribute("data-dot-only") ?? false,
    awayWidth: away ? Math.round(away.getBoundingClientRect().width) : null,
    tryCut: cut(tryBtn),
    tryRect: tryBox ? { width: Math.round(tryBox.width), height: Math.round(tryBox.height) } : null,
    tryCenterHitsTry: !!(tryBtn && centerHit && (centerHit === tryBtn || tryBtn.contains(centerHit))),
    intersections,
    sideways: document.documentElement.scrollWidth > window.innerWidth + 0.5,
  };
})()`;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const htmlPath = process.argv.at(-1) ?? "";
  const folder = dirname(htmlPath);
  app.setPath("userData", join(folder, "profile"));
  await app.whenReady();
  const server = createServer(async (req, res) => {
    const reqPath = (req.url ?? "/").split("?")[0] ?? "/";
    const file = reqPath === "/" ? "page.html" : reqPath.replace(/^\/+/u, "");
    try {
      const data = await readFile(join(folder, file));
      res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}/`;
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    useContentSize: true,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  win.webContents.on("console-message", (event) => {
    if (event.level === "error") process.stderr.write(`${event.message}\n`);
  });
  try {
    await win.loadURL(url);
    const page = win.webContents;
    await page.insertCSS("* { animation: none !important; transition: none !important; }");
    const frame = () => page.executeJavaScript("new Promise(requestAnimationFrame)");
    const settle = async () => {
      await frame();
      await frame();
    };
    const resize = async (w: number, h: number, compact: boolean) => {
      win.setContentSize(w, h);
      await page.executeJavaScript(`window.__awayTest.setCompact(${compact})`);
      await settle();
    };

    // 1. Desktop (1440x900) full lifecycle: drop (<2s) -> reconnecting (+2s) -> unreachable -> Try now (focus + width + announce) -> failed -> back
    await resize(1440, 900, false);
    await page.executeJavaScript(`document.querySelector("textarea")?.focus()`);
    await settle();
    const dBefore = await page.executeJavaScript(MEASURE);
    await page.executeJavaScript(`window.__awayTest.setReconnecting()`);
    await wait(600);
    await settle();
    const dShortDrop = await page.executeJavaScript(MEASURE);
    await wait(1600);
    await settle();
    const dReconnecting = await page.executeJavaScript(MEASURE);
    await page.executeJavaScript(`window.__awayTest.setUnreachable()`);
    await settle();
    const dUnreachable = await page.executeJavaScript(MEASURE);
    await page.executeJavaScript(`document.querySelector(".away-chrome-badge--warn")?.click()`);
    await settle();
    const dPopoverText = await page.executeJavaScript(
      `document.querySelector(".away-chrome-popover")?.textContent ?? null`,
    );
    await page.executeJavaScript(
      `document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`,
    );
    await settle();
    const dPopoverAfterEsc = await page.executeJavaScript(
      `document.querySelector(".away-chrome-popover") !== null`,
    );
    // Focus Try now and press it: keeps focus, zero width change, announces reconnecting, then announces failed try.
    await page.executeJavaScript(`(() => {
      const btn = document.querySelector(".away-chrome-try");
      btn?.focus();
      btn?.click();
    })()`);
    await settle();
    const dTrying = await page.executeJavaScript(MEASURE);
    await page.executeJavaScript(`window.__awayTest.finishTry()`);
    await wait(500);
    await settle();
    const dAfterTry = await page.executeJavaScript(MEASURE);
    await page.executeJavaScript(`document.querySelector("textarea")?.focus()`);
    await page.executeJavaScript(`window.__awayTest.setConnected()`);
    await wait(600);
    await settle();
    const dBack = await page.executeJavaScript(MEASURE);

    // 2. Hard case: narrow desktop headers (900, 640, 520, 420px) with 3 tabs + recording + away + back
    await resize(900, 600, false);
    await page.executeJavaScript(`window.__awayTest.setMode("narrow-tabs")`);
    await page.executeJavaScript(`window.__awayTest.setUnreachable()`);
    await wait(2100);
    await settle();
    const dNarrow900 = await page.executeJavaScript(MEASURE_HEADER_COLLISIONS);
    await resize(640, 600, false);
    const dNarrow640 = await page.executeJavaScript(MEASURE_HEADER_COLLISIONS);
    await resize(520, 600, false);
    const dNarrow520 = await page.executeJavaScript(MEASURE_HEADER_COLLISIONS);
    await resize(420, 600, false);
    const dNarrow420 = await page.executeJavaScript(MEASURE_HEADER_COLLISIONS);
    // Clicking the dot-only badge at 420px opens the popover with words + advice + Try now.
    await page.executeJavaScript(`document.querySelector(".away-chrome-badge--warn")?.click()`);
    await settle();
    const dNarrow420Popover = await page.executeJavaScript(`({
      text: document.querySelector(".away-chrome-popover")?.textContent ?? null,
      hasTry: (() => {
        const btn = document.querySelector(".away-chrome-popover-actions button");
        return !!(btn && getComputedStyle(btn.parentElement).display !== "none" && btn.textContent === "Try now");
      })(),
    })`);
    await page.executeJavaScript(
      `document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`,
    );
    await page.executeJavaScript(`window.__awayTest.setMode("standard")`);
    await page.executeJavaScript(`window.__awayTest.setConnected()`);
    await wait(600);

    // 3. Phone (390x844) full lifecycle: drop (<2s) -> reconnecting (+2s) -> unreachable -> Try now (center tap) -> tryFailed -> back
    await page.executeJavaScript(`window.__awayTest.resetTries()`);
    await resize(390, 844, true);
    await page.executeJavaScript(`document.querySelector("textarea")?.focus()`);
    await settle();
    const pBefore = await page.executeJavaScript(MEASURE);
    await page.executeJavaScript(`window.__awayTest.setReconnecting()`);
    await wait(600);
    await settle();
    const pShortDrop = await page.executeJavaScript(MEASURE);
    await wait(1600);
    await settle();
    const pReconnecting = await page.executeJavaScript(MEASURE);
    await page.executeJavaScript(`window.__awayTest.setUnreachable()`);
    await settle();
    const pUnreachable = await page.executeJavaScript(MEASURE);
    // Tap pill title -> sheet opens with advice at top
    await page.executeJavaScript(`document.querySelector(".window-pill-title")?.click()`);
    await settle();
    const pSheetAdvice = await page.executeJavaScript(
      `document.querySelector(".window-sheet-away")?.textContent ?? null`,
    );
    await page.executeJavaScript(`document.querySelector(".window-sheet-scrim")?.click()`);
    await settle();
    // Measure pairwise zero-intersection inside pill at 390, 360, 320 px and tap Try now's center at 320 px.
    const pPill390 = await page.executeJavaScript(MEASURE_PILL_TRUNCATION);
    await resize(360, 844, true);
    const pPill360 = await page.executeJavaScript(MEASURE_PILL_TRUNCATION);
    await resize(320, 844, true);
    const pPill320 = await page.executeJavaScript(MEASURE_PILL_TRUNCATION);
    // Tap at Try now's geometric center at 320 px -> must hit Try now and trigger a try, NOT open sheet.
    await page.executeJavaScript(`(() => {
      const btn = document.querySelector(".window-pill-try");
      if (!btn) return;
      const r = btn.getBoundingClientRect();
      const target = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      target?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
    })()`);
    await settle();
    const pTry320 = await page.executeJavaScript(`({
      tries: window.__awayTest.getTries(),
      sheetOpen: document.querySelector(".window-sheet-away") !== null,
      state: document.querySelector("[data-away-status]")?.getAttribute("data-state") ?? null,
      tryBusy: document.querySelector(".window-pill-try")?.getAttribute("aria-busy") === "true",
    })`);
    await page.executeJavaScript(`window.__awayTest.finishTry()`);
    await wait(500);
    await settle();
    // Back to 390 px to record trying -> failed -> back pillLeft & titleX timeline.
    await resize(390, 844, true);
    await page.executeJavaScript(`document.querySelector(".window-pill-try")?.click()`);
    await settle();
    const pTrying = await page.executeJavaScript(MEASURE);
    await page.executeJavaScript(`window.__awayTest.finishTry()`);
    await wait(500);
    await settle();
    const pAfterTry = await page.executeJavaScript(MEASURE);
    await page.executeJavaScript(`document.querySelector("textarea")?.focus()`);
    await page.executeJavaScript(`window.__awayTest.setConnected()`);
    await wait(600);
    await settle();
    const pBack = await page.executeJavaScript(MEASURE);

    // 4. Phone keyboard up (390x420)
    await resize(390, 420, true);
    const pKeyboard = await page.executeJavaScript(MEASURE);

    // 5. Compact 640 px zero-shift check (before -> unreachable -> back)
    await resize(640, 844, true);
    const p640Before = await page.executeJavaScript(MEASURE);
    await page.executeJavaScript(`window.__awayTest.setUnreachable()`);
    await wait(2100);
    await settle();
    const p640Unreachable = await page.executeJavaScript(MEASURE);
    await page.executeJavaScript(`window.__awayTest.setConnected()`);
    await wait(600);
    await settle();

    // 6. Hard case: 390px phone pill truncation order (long quark + place + computer name)
    await resize(390, 844, true);
    await page.executeJavaScript(`window.__awayTest.setMode("long-pill")`);
    await page.executeJavaScript(`window.__awayTest.setUnreachable()`);
    await wait(2100);
    await settle();
    const pLongPill = await page.executeJavaScript(MEASURE_PILL_TRUNCATION);

    // 7. Real Chromium IndexedDB persistence for staged attachment bytes across a real page reload
    await page.executeJavaScript(
      `window.__awayTest.stagePut("idb-1", "spec.txt", "kept in indexeddb")`,
    );
    await new Promise<void>((done) => {
      page.once("did-finish-load", () => done());
      page.reload();
    });
    await settle();
    const stagedAfterReload = await page.executeJavaScript(`window.__awayTest.stageGet("idb-1")`);
    await page.executeJavaScript(`window.__awayTest.stageRemove("idb-1")`);
    const stagedAfterRemove = await page.executeJavaScript(`window.__awayTest.stageGet("idb-1")`);

    process.stdout.write(
      `LAYOUT ${JSON.stringify({
        desktop: {
          before: dBefore,
          shortDrop: dShortDrop,
          reconnecting: dReconnecting,
          unreachable: dUnreachable,
          popoverText: dPopoverText,
          popoverAfterEsc: dPopoverAfterEsc,
          trying: dTrying,
          afterTry: dAfterTry,
          back: dBack,
          narrow900: dNarrow900,
          narrow640: dNarrow640,
          narrow520: dNarrow520,
          narrow420: dNarrow420,
          narrow420Popover: dNarrow420Popover,
        },
        phone: {
          before: pBefore,
          shortDrop: pShortDrop,
          reconnecting: pReconnecting,
          unreachable: pUnreachable,
          sheetAdvice: pSheetAdvice,
          pill390: pPill390,
          pill360: pPill360,
          pill320: pPill320,
          try320: pTry320,
          trying: pTrying,
          afterTry: pAfterTry,
          back: pBack,
          keyboard: pKeyboard,
          c640Before: p640Before,
          c640Unreachable: p640Unreachable,
          longPill: pLongPill,
        },
        staged: {
          afterReload: stagedAfterReload,
          afterRemove: stagedAfterRemove,
        },
      })}\n`,
    );
  } catch (error) {
    process.stderr.write(`${String(error)}\n`);
    process.exitCode = 1;
  } finally {
    server.close();
    win.destroy();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
void main();
