import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

/** Where each sent card and its parts are, and what of them shows. */
const READ = `{
  const shown = (e) => !!e && getComputedStyle(e).opacity !== "0" && getComputedStyle(e).visibility !== "hidden";
  const box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); };
  const cards = (label) => [...document.querySelectorAll('[aria-label="' + label + '"] > li')];
  ({
    sent: cards("Sent").map((card) => {
      const ways = card.querySelector(".matter-gluon-ways");
      const title = card.querySelector(".matter-gluon-title");
      return {
        box: box(card),
        title: box(title),
        ways: shown(ways) && [...ways.querySelectorAll("button")].every(shown),
        status: shown(card.querySelector(".matter-gluon-status")),
        clear: ways.getBoundingClientRect().left >= title.getBoundingClientRect().right,
        inside: ways.getBoundingClientRect().right <= card.getBoundingClientRect().right,
      };
    }),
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
    reply: cards("Reply").map((card) => [...card.querySelectorAll(".matter-gluon-ways button")].every(shown)),
    hovers: matchMedia("(hover: hover)").matches,
    pressed: structuredClone(window.pressed),
  });
}`;

async function main() {
  app.setPath("userData", join(dirname(process.argv.at(-1) ?? ""), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 900,
    height: 600,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  try {
    await window.loadFile(process.argv.at(-1) ?? "");
    const page = window.webContents;
    await page.insertCSS("* { animation: none !important; transition: none !important; }");
    const frame = () => page.executeJavaScript("new Promise(requestAnimationFrame)");
    const read = async () => {
      await frame();
      await frame();
      return page.executeJavaScript(READ);
    };
    const centre = (selector: string, x = 0.5) =>
      page.executeJavaScript(`{
        const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        ({ x: Math.round(r.left + r.width * ${x}), y: Math.round(r.top + r.height / 2) });
      }`);
    // Electron requires its window focused for sendInputEvent.
    const move = (point: { x: number; y: number }) => {
      window.focus();
      page.sendInputEvent({ type: "mouseMove", ...point });
    };
    const key = (keyCode: string) => {
      window.focus();
      page.sendInputEvent({ type: "keyDown", keyCode });
      page.sendInputEvent({ type: "keyUp", keyCode });
    };
    await frame();
    const away = { x: 880, y: 580 };
    move(away);
    const rest = await read();
    const first = '[aria-label="Sent"] > li:first-child';
    move(await centre(`${first} .matter-gluon-main`, 0.2));
    const pointed = await read();
    // A card with no way in keeps saying why under the pointer.
    move(await centre('[aria-label="Sent"] > li:nth-child(3) .matter-gluon-main', 0.2));
    const unavailable = await read();
    const head = await centre(`${first} .matter-gluon-main`, 0.2);
    window.focus();
    page.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...head });
    page.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...head });
    move(away);
    await read();
    // From the button before them, the keyboard reaches the second card's head.
    await page.executeJavaScript(
      `[...document.querySelectorAll("button")].find((b) => b.textContent === "Before the items").focus()`,
    );
    key("Tab");
    key("Tab");
    key("Tab");
    key("Tab");
    const focused = await read();
    const focus = await page.executeJavaScript(
      `document.activeElement?.closest('[aria-label="Sent"] > li') === document.querySelector('[aria-label="Sent"] > li:nth-child(2)')`,
    );
    process.stdout.write(
      `HELD ${JSON.stringify({ rest, pointed, unavailable, focused, focus })}\n`,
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
