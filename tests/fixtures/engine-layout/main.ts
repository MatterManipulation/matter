import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

async function main() {
  const file = process.argv.at(-1) ?? "";
  app.setPath("userData", join(dirname(file), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({ width: 980, height: 900, webPreferences: { sandbox: true } });
  try {
    await window.loadFile(file);
    const card = [];
    const rows = [];
    const scenarios = await window.webContents.executeJavaScript("window.scenarios");
    for (const narrow of [false, true]) {
      for (let at = 0; at < scenarios; at++) {
        await window.webContents.executeJavaScript(`window.scenario("card", ${at}, ${narrow})`);
        await window.webContents.executeJavaScript("new Promise(requestAnimationFrame)");
        card.push(
          await window.webContents.executeJavaScript(`{
        const card = document.querySelector('[aria-label="First open"]');
        const next = [...card.querySelectorAll('button')].find(e => e.textContent === 'Next');
        const install = [...card.querySelectorAll('button')].find(e => e.getAttribute('aria-label') === 'Install Claude');
        ({ height: card.getBoundingClientRect().height, next: next.getBoundingClientRect().top, overflow: card.scrollWidth > card.clientWidth,
           twoFilled: !!install && getComputedStyle(install).backgroundColor === getComputedStyle(next).backgroundColor });
      }`),
        );
        await window.webContents.executeJavaScript(`window.scenario("settings", ${at}, ${narrow})`);
        await window.webContents.executeJavaScript("new Promise(requestAnimationFrame)");
        rows.push(
          await window.webContents.executeJavaScript(`{
        const section = document.querySelector('[aria-label="Agent settings"]');
        const rows = [...section.querySelectorAll('[aria-labelledby]')].filter(e => ['Claude','Codex','OpenCode','Pi'].includes(document.getElementById(e.getAttribute('aria-labelledby')).textContent));
        rows.map(e => ({ name: document.getElementById(e.getAttribute('aria-labelledby')).textContent, height: e.getBoundingClientRect().height, problem: !!e.querySelector('[data-problem]'), said: !!e.querySelector('.settings-engine-program-after') }));
      }`),
        );
      }
    }
    const notices = [];
    for (const width of [728, 414, 320]) {
      await window.webContents.executeJavaScript(
        `window.scenario("settings", 2, false, ${width}, true)`,
      );
      await window.webContents.executeJavaScript("new Promise(requestAnimationFrame)");
      notices.push(
        await window.webContents.executeJavaScript(`{
        const notice = document.querySelector('[role="note"]');
        const check = [...notice.querySelectorAll('button')].find(e => e.textContent === 'Check again');
        const dismiss = notice.querySelector('[aria-label="Dismiss PATH notice"]');
        ({ width: ${width}, text: notice.querySelector('p').getBoundingClientRect().toJSON(), check: check.getBoundingClientRect().toJSON(), dismiss: dismiss.getBoundingClientRect().toJSON() });
      }`),
      );
    }
    const recovery = await window.webContents.executeJavaScript(`{
        const status = document.querySelector('[aria-label="Pi status"]');
        const alert = status.querySelector('[role="alert"]');
        const text = 'Update it the way you installed it.';
        const node = document.createTreeWalker(alert, NodeFilter.SHOW_TEXT).nextNode();
        const at = node.textContent.indexOf(text);
        if (at < 0) throw new Error('Pi has no manual update advice');
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + text.length);
        // The whole failure: every line of its words inside the row, none cut.
        const box = status.getBoundingClientRect();
        const all = document.createRange();
        all.selectNodeContents(alert);
        const whole = [...all.getClientRects()].every((line) => line.left >= box.left - 0.5 && line.right <= box.right + 0.5 && line.bottom <= box.bottom + 0.5)
          && alert.scrollWidth <= alert.clientWidth + 0.5;
        ({ text: range.toString(), ...range.getBoundingClientRect().toJSON(), visible: box.toJSON(), whole, words: alert.textContent });
      }`);
    // The narrowest row whose program is older than Matter was tried with:
    // every part of its line in sight, none cut.
    await window.webContents.executeJavaScript(`window.scenario("settings", 2, true)`);
    await window.webContents.executeJavaScript("new Promise(requestAnimationFrame)");
    const older = await window.webContents.executeJavaScript(`{
        const status = document.querySelector('[aria-label="OpenCode status"]');
        const box = status.getBoundingClientRect();
        const parts = [...status.querySelectorAll("span")];
        const all = document.createRange();
        all.selectNodeContents(status);
        ({
          words: status.textContent,
          cut: parts.filter((part) => part.scrollWidth > part.clientWidth + 0.5).map((part) => part.textContent),
          inside: [...all.getClientRects()].every((line) => line.left >= box.left - 0.5 && line.right <= box.right + 0.5 && line.bottom <= box.bottom + 0.5),
        });
      }`);
    process.stdout.write(`ENGINES ${JSON.stringify({ card, rows, notices, older, recovery })}\n`);
  } catch (error) {
    process.stderr.write(String(error));
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
void main();
