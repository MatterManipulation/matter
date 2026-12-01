import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

async function main() {
  app.setPath("userData", join(dirname(process.argv.at(-1) ?? ""), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 1100,
    height: 800,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  window.webContents.on("console-message", (event) => {
    process.stderr.write(`${event.message}\n`);
  });
  try {
    await window.loadFile(process.argv.at(-1) ?? "");
    const page = window.webContents;
    // Electron requires its window focused for sendInputEvent, including
    // when other native fixtures share the suite's display.
    const press = (point: { x: number; y: number }) => {
      window.focus();
      page.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...point });
      page.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...point });
    };
    // This checks stacking after the menu has opened, independent of its entrance animation.
    const still = await page.insertCSS(
      "* { animation: none !important; transition: none !important; }",
    );
    const frame = () => page.executeJavaScript("new Promise(requestAnimationFrame)");
    await frame();
    await page.executeJavaScript(`{
    const log = document.querySelector('[role="log"]');
      if (!log) throw new Error('No transcript');
      log.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true }));
    log.scrollTop = 0;
    log.dispatchEvent(new Event('scroll'));
  }`);
    await frame();
    const trigger = await page.executeJavaScript(`{
    const button = document.querySelector('button[aria-label="Agent and model"]');
    const rect = button.getBoundingClientRect();
    ({ x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) });
  }`);
    press(trigger);
    await frame();
    const result = await page.executeJavaScript(`{
    const pill = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Scroll to end');
    const menu = document.querySelector('[role="dialog"][aria-label="Agent and model"]');
      if (!pill) throw new Error('Missing scroll pill');
      if (!menu) throw new Error('Missing agent picker');
    const rect = pill.getBoundingClientRect();
      const popup = menu.getBoundingClientRect();
      const left = Math.max(rect.left, popup.left), right = Math.min(rect.right, popup.right);
      const top = Math.max(rect.top, popup.top), bottom = Math.min(rect.bottom, popup.bottom);
      const overlaps = right > left && bottom > top;
      const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
      ({ pickerAbovePill: overlaps && menu.contains(hit), rect: rect.toJSON(), popup: popup.toJSON(), hit: hit?.outerHTML.slice(0, 200), layers: [document.querySelector(".conversation-frame"), document.querySelector(".conversation-dock"), menu].map(e=>({class:e.className,z:getComputedStyle(e).zIndex,pointer:getComputedStyle(e).pointerEvents,parent:e.parentElement.className})) });
  }`);
    await page.removeInsertedCSS(still);
    window.focus();
    page.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    page.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    const mark = await page.executeJavaScript(`{
      const button = document.querySelector('button[aria-label="Matter"]');
      const rect = button.getBoundingClientRect();
      ({ x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) });
    }`);
    press(mark);
    await frame();
    const words = () =>
      page.executeJavaScript(`{
      const card = document.querySelector('[role="status"]');
      const [owner, answer] = card.getAttribute('aria-label').split(': ');
      const leaf = text => [...card.querySelectorAll('span')].find(e => e.children.length === 0 && e.textContent === text);
      const name = leaf(owner), body = leaf(answer);
      if (!name || !body) throw new Error('Owner and answer need separate lines');
      const box = card.getBoundingClientRect(), heading = name.getBoundingClientRect(), message = body.getBoundingClientRect();
      const style = getComputedStyle(body), range = document.createRange();
      range.setStart(body.firstChild, 0);
      range.setEnd(body.firstChild, answer.length <= 75 ? answer.length : answer.lastIndexOf(' ', 75));
      const prefix = [...range.getClientRects()];
      ({ lines: Math.round(message.height / parseFloat(style.lineHeight)), ownerAbove: message.top >= heading.bottom - 1, muted: style.color !== getComputedStyle(name).color, clamped: body.scrollHeight > body.clientHeight, prefixLines: new Set(prefix.map(r => Math.round(r.top))).size, prefixWhole: prefix.every(r => r.left >= message.left - 1 && r.right <= message.right + 1 && r.bottom <= message.bottom + 1), actionsCentred: [...card.querySelectorAll('button')].every(b => {const r = b.getBoundingClientRect();return Math.abs(r.y + r.height / 2 - box.y - box.height / 2) < 1;}) });
    }`);
    const shortCard = await words();
    const long = await page.executeJavaScript(`{
      const button = [...document.querySelectorAll('button')].find(b => b.textContent === 'Long answer');
      const r = button.getBoundingClientRect();
      ({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
    }`);
    press(long);
    await frame();
    const longCard = await words();
    // The focus-return check below starts from the mark, as before.
    press(mark);
    await frame();
    const focusWasMark = await page.executeJavaScript(
      `document.activeElement === document.querySelector('button[aria-label="Matter"]')`,
    );
    const dismiss = await page.executeJavaScript(`{
      const button = document.querySelector('button[aria-label="Dismiss"]');
      if (!button) throw new Error('No Dismiss button');
      const rect = button.getBoundingClientRect();
      ({ x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) });
    }`);
    // Register before native input: the animation makes the focused button
    // inert before removing the card, unlike a JSDOM render without motion.
    const returned = page.executeJavaScript(`new Promise(resolve => {
      const observer = new MutationObserver(() => {
        if (document.querySelector('[role="status"]')) return;
        observer.disconnect();
        resolve(document.activeElement === document.querySelector('button[aria-label="Matter"]'));
      });
      observer.observe(document.body, { childList: true, subtree: true });
    })`);
    press(dismiss);
    process.stdout.write(
      `LAYOUT ${JSON.stringify({ ...result, shortCard, longCard, focusWasMark, focusReturned: await returned })}\n`,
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
