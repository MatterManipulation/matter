import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

/** What a surface is painted with, as the window draws it. */
const READ = `{
  const ground = (element) => {
    if (!element) throw new Error('A surface is missing');
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, filter: style.backdropFilter };
  };
  const clear = (element) => /^rgba\\(0, 0, 0, 0\\)$|\\/ 0\\)$/.test(getComputedStyle(element).backgroundColor);
  const pill = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Scroll to end');
  // The message box: the first surface with a ground of its own under the words typed.
  let box = document.querySelector('textarea')?.parentElement;
  while (box && clear(box)) box = box.parentElement;
  ({ pill: ground(pill), box: ground(box), card: ground(document.querySelector('[role="status"]')), window: ground(document.querySelector('[aria-label="A window"]')), fixed: (() => { const at = document.querySelector('[aria-label="Fixed in the window"]').getBoundingClientRect(); return { x: at.x, y: at.y }; })() });
}`;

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
    await page.insertCSS("* { animation: none !important; transition: none !important; }");
    const frame = () => page.executeJavaScript("new Promise(requestAnimationFrame)");
    await frame();
    // Away from the end, so Scroll to end shows.
    await page.executeJavaScript(`{
      const log = document.querySelector('[role="log"]');
      if (!log) throw new Error('No transcript');
      log.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true }));
      log.scrollTop = 0;
      log.dispatchEvent(new Event('scroll'));
    }`);
    await frame();
    // As appearance.ts sets them: Solid, then glass the person can see through.
    const solid = await page.executeJavaScript(`{
      const root = document.documentElement;
      root.removeAttribute('data-glass');
      root.style.setProperty('--matter-glass-density', '100%');
      root.style.setProperty('--matter-glass-blur', '0px');
    }; ${READ}`);
    const glass = await page.executeJavaScript(`{
      const root = document.documentElement;
      root.setAttribute('data-glass', '');
      root.style.setProperty('--matter-glass-density', '72%');
      root.style.setProperty('--matter-glass-blur', '24px');
    }; ${READ}`);
    process.stdout.write(`SURFACES ${JSON.stringify({ solid, glass })}\n`);
  } catch (error) {
    process.stderr.write(`${String(error)}\n`);
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
void main();
