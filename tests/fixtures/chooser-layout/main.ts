import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

/** Matter's chooser of another computer's folders, laid out for real: where
 * the sheet and Up are over a full folder and over an empty one, a real
 * press where Up was, and how the path field and the hidden switch read. */
async function main() {
  const file = process.argv.at(-1) ?? "";
  const empty = process.argv.at(-2) ?? "";
  app.setPath("userData", join(dirname(file), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 1440,
    height: 960,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  const page = window.webContents;
  /** Resolves once `test`, a page expression, is true, read each frame. */
  const until = (test: string) =>
    page.executeJavaScript(`new Promise((done) => {
      const at = () => (${test}) ? done() : requestAnimationFrame(at);
      at();
    })`);
  const read = () =>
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
    await window.loadFile(file);
    // Read once the sheet has finished opening.
    await until(
      "document.querySelectorAll('.chooser-row').length === 20 && document.getAnimations().length === 0",
    );
    const full = await read();
    // The deep folder, typed and gone to: it holds nothing.
    await page.executeJavaScript(`(() => {
      const field = document.querySelector('input[aria-label="Path"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(empty)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.form.requestSubmit();
    })()`);
    await until("document.querySelector('.chooser-empty')");
    const emptied = await read();
    // A real press where Up was before the folder turned out empty.
    const x = Math.round(full.up.left + full.up.width / 2);
    const y = Math.round(full.up.top + full.up.height / 2);
    page.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
    page.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
    await until(
      `!document.querySelector('.chooser-sheet') || document.querySelector('.chooser-sheet ul').getAttribute('aria-label') !== ${JSON.stringify(empty)}`,
    );
    await until(
      "!document.querySelector('.chooser-sheet') || document.querySelector('.chooser-row')",
    );
    const pressed = await read();
    const answered = await page.executeJavaScript("document.body.dataset.answered ?? null");
    process.stdout.write(`CHOOSER ${JSON.stringify({ full, emptied, pressed, answered })}\n`);
  } catch (error) {
    process.stderr.write(String(error));
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
void main();
