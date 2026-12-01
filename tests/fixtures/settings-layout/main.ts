import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

async function main() {
  const file = process.argv.at(-1) ?? "";
  app.setPath("userData", join(dirname(file), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 980,
    height: 720,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  const page = window.webContents;
  try {
    await window.loadFile(file);
    const frame = () => page.executeJavaScript("new Promise(requestAnimationFrame)");
    await frame();
    const initial = await page.executeJavaScript(`{
      const strip = document.querySelector('[role="tablist"]');
      const tabs = [...strip.querySelectorAll('[role="tab"]')];
      const row = [...document.querySelectorAll('fieldset')].find(e => document.getElementById(e.getAttribute('aria-labelledby')).textContent === 'List terminals');
      const name = document.getElementById(row.getAttribute('aria-labelledby'));
      const box = row.getBoundingClientRect(), label = name.getBoundingClientRect();
      const style = getComputedStyle(row), edge = getComputedStyle(strip);
      const padding = ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth'].reduce((sum, key) => sum + parseFloat(style[key]), 0);
      ({ oneLine: tabs.every(tab => Math.abs(tab.getBoundingClientRect().top - tabs[0].getBoundingClientRect().top) < 1), stripHeight: strip.getBoundingClientRect().height, tabHeight: tabs[0].getBoundingClientRect().height, overflows: strip.scrollWidth > strip.clientWidth, centred: Math.abs(box.top + box.height / 2 - label.top - label.height / 2) < 1, contentSized: Math.abs(box.height - label.height - padding) < 1, before: parseFloat(edge.getPropertyValue('--tabs-before')), after: parseFloat(edge.getPropertyValue('--tabs-after')) });
    }`);
    const settings = await page.executeJavaScript(`{
      const tab = [...document.querySelectorAll('[role="tab"]')].find(e => e.textContent === 'Settings');
      const rect = tab.getBoundingClientRect();
      ({ x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) });
    }`);
    page.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...settings });
    page.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...settings });
    await frame();
    const tall = await page.executeJavaScript(`{
      const strip = document.querySelector('[role="tablist"]'), tab = strip.querySelector('[role="tab"]');
      const text = document.createRange(); text.selectNodeContents(tab);
      const style = getComputedStyle(tab), box = tab.getBoundingClientRect();
      const inset = ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth'].reduce((sum, key) => sum + parseFloat(style[key]), 0);
      ({ height: strip.getBoundingClientRect().height, natural: box.height + 1 >= text.getBoundingClientRect().height + inset });
    }`);
    const point = await page.executeJavaScript(`{
      const button = [...document.querySelectorAll('button')].find(e => e.textContent === 'Open Log');
      const rect = button.getBoundingClientRect();
      ({ x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) });
    }`);
    page.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...point });
    page.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...point });
    await frame();
    await frame();
    const chosen = await page.executeJavaScript(`{
      const strip = document.querySelector('[role="tablist"]');
      const tab = strip.querySelector('[aria-selected="true"]');
      const outer = strip.getBoundingClientRect(), inner = tab.getBoundingClientRect(), edge = getComputedStyle(strip);
      ({ name: tab.textContent, visible: inner.left >= outer.left && inner.right <= outer.right + 1 && inner.top >= outer.top && inner.bottom <= outer.bottom + 1, scrolled: strip.scrollLeft > 0, before: parseFloat(edge.getPropertyValue('--tabs-before')), after: parseFloat(edge.getPropertyValue('--tabs-after')) });
    }`);
    const tools = await page.executeJavaScript(`{
      const tab = [...document.querySelectorAll('[role="tab"]')].find(e => e.textContent === 'Tools');
      const rect = tab.getBoundingClientRect(), x = Math.round(rect.x + rect.width / 2), y = Math.round(rect.y + rect.height / 2);
      if (!tab.contains(document.elementFromPoint(x, y))) throw new Error('Tools tab is not reachable');
      ({ x, y });
    }`);
    page.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...tools });
    page.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...tools });
    await frame();
    const pressed = await page.executeJavaScript(
      `document.querySelector('[role="tab"][aria-selected="true"]').textContent`,
    );
    // The narrow pane's head: its title whole, the computer's name giving way.
    const narrowHead = await page.executeJavaScript(`{
      const head = document.querySelector('.narrow-pane .settings-head');
      const title = head.querySelector('.settings-pane-title');
      const name = head.querySelector('.settings-computer-name');
      const box = head.getBoundingClientRect(), button = head.querySelector('.settings-computer').getBoundingClientRect();
      ({ title: title.textContent, titleWhole: title.scrollWidth <= title.clientWidth, nameCut: name.scrollWidth > name.clientWidth, nameShown: name.clientWidth, inside: button.right <= box.right + 0.5 });
    }`);
    process.stdout.write(
      `SETTINGS ${JSON.stringify({ initial, tall, chosen, pressed, narrowHead })}\n`,
    );
  } catch (error) {
    process.stderr.write(String(error));
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
void main();
