import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

// The first open's agent card in Matter's smallest window (src/shell/main.ts):
// its actions in sight and taking a real press, and Enter where its focus is.
async function main() {
  const file = process.argv.at(-1) ?? "";
  app.setPath("userData", join(dirname(file), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 980,
    height: 680,
    useContentSize: true,
    show: true,
    webPreferences: { sandbox: true },
  });
  try {
    await window.loadFile(file);
    const page = window.webContents;
    const frame = () => page.executeJavaScript("new Promise(requestAnimationFrame)");
    // The agent asks, and the card hears, within a few frames of a press.
    const settle = async () => {
      for (let each = 0; each < 4; each++) await frame();
    };
    const show = async (found: string, hold = false) => {
      await page.executeJavaScript(`window.show(${JSON.stringify(found)}, ${hold})`);
      await settle();
    };
    /** A real press at the centre of the button named `name`. */
    const press = async (name: string) => {
      const at = await page.executeJavaScript(`{
        const button = [...document.querySelectorAll("button")].find((each) => (each.getAttribute("aria-label") ?? each.textContent.trim()) === ${JSON.stringify(name)});
        const box = button.getBoundingClientRect();
        ({ x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) });
      }`);
      window.focus();
      page.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, x: at.x, y: at.y });
      page.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, x: at.x, y: at.y });
      await settle();
    };
    const result: Record<string, unknown> = {};
    for (const found of ["five", "none"]) {
      await show(found);
      const focus = await page.executeJavaScript(
        "({ tag: document.activeElement.tagName, name: document.activeElement.textContent.trim() })",
      );
      // Enter, as a keyboard sends it, wherever the card put the focus.
      window.focus();
      page.sendInputEvent({ type: "keyDown", keyCode: "Return" });
      page.sendInputEvent({ type: "char", keyCode: "\r" });
      page.sendInputEvent({ type: "keyUp", keyCode: "Return" });
      await settle();
      const enter = await page.executeJavaScript("[...window.heard]");
      const actions = [];
      for (const name of ["Later", "Next"]) {
        await show(found);
        const at = await page.executeJavaScript(`{
          const button = [...document.querySelectorAll(".onboarding-actions button")].find((each) => each.textContent.trim() === ${JSON.stringify(name)});
          const box = button.getBoundingClientRect();
          const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2);
          ({ x, y, inSight: box.top >= 0 && box.bottom <= innerHeight, reached: button.contains(document.elementFromPoint(x, y)) });
        }`);
        window.focus();
        page.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, x: at.x, y: at.y });
        page.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, x: at.x, y: at.y });
        await settle();
        actions.push({
          name,
          inSight: at.inSight,
          reached: at.reached,
          heard: await page.executeJavaScript("[...window.heard]"),
        });
      }
      const card = await page.executeJavaScript(`{
        const box = document.querySelector(".onboarding-card").getBoundingClientRect();
        const choices = document.querySelector(".onboarding-scroll");
        ({ bottom: Math.round(box.bottom), scrolls: choices.scrollHeight > choices.clientHeight });
      }`);
      result[found] = { focus, enter, actions, card };
    }
    // A choice that isn't answered: every control waits for it, and says so.
    await show("five", true);
    await press("Next");
    const names = ["Later", "Claude", "Codex", "Works on its own", "Asks before each change"];
    const inert = await page.executeJavaScript(`{
      const named = (name) => [...document.querySelectorAll("button")].find((each) => (each.getAttribute("aria-label") ?? each.textContent.trim()) === name);
      const next = named("Next");
      ({ off: ${JSON.stringify(names)}.filter((name) => named(name).matches(":disabled")), next: next.getAttribute("aria-busy"), said: document.querySelector('[role="status"]')?.textContent ?? null });
    }`);
    for (const name of names) await press(name);
    await press("Next");
    result.pending = { ...inert, heard: await page.executeJavaScript("[...window.heard]") };
    result.size = await page.executeJavaScript("[innerWidth, innerHeight]");
    // At each size Matter's window or a phone gives it, the card's last choice,
    // scrolled to its end, and its actions never overlap: the choices scroll
    // clear above the actions.
    const clear: Record<string, unknown> = {};
    for (const [width, height] of [
      [1280, 820],
      [980, 680],
      [390, 844],
      [320, 640],
    ] as const) {
      window.setContentSize(width, height);
      await settle();
      await show("five");
      // At rest, nothing of the choices is painted beside the actions: the strip
      // from the choices' end to the actions' foot, left of Later, pictured with
      // the choices shown and again with them hidden, is the same picture.
      const strip = await page.executeJavaScript(`{
        const choices = document.querySelector(".onboarding-scroll");
        choices.scrollTo({ top: 0, behavior: "instant" });
        const c = choices.getBoundingClientRect();
        const a = document.querySelector(".onboarding-actions").getBoundingClientRect();
        const later = document.querySelector(".onboarding-actions button").getBoundingClientRect();
        const card = document.querySelector(".onboarding-card").getBoundingClientRect();
        ({ x: Math.ceil(card.left + 4), y: Math.ceil(c.bottom + 1), width: Math.floor(later.left - card.left - 12), height: Math.floor(a.bottom - c.bottom - 2) });
      }`);
      await settle();
      let painted = false;
      if (strip.width > 0 && strip.height > 0) {
        const shown = (await page.capturePage(strip)).toBitmap();
        await page.executeJavaScript(
          'document.querySelector(".onboarding-scroll").style.visibility = "hidden"',
        );
        await settle();
        const hidden = (await page.capturePage(strip)).toBitmap();
        await page.executeJavaScript(
          'document.querySelector(".onboarding-scroll").style.visibility = ""',
        );
        painted = !shown.equals(hidden);
      }
      // Scrolled to its end.
      await page.executeJavaScript(`{
        const scroll = document.querySelector(".onboarding-scroll");
        scroll.scrollTo({ top: scroll.scrollHeight, behavior: "instant" });
      }`);
      await settle();
      clear[`${width}x${height}`] = {
        painted,
        ...(await page.executeJavaScript(`{
        const choices = document.querySelector(".onboarding-scroll");
        const rows = [...choices.querySelectorAll("button")];
        const last = rows.at(-1).getBoundingClientRect();
        const actions = document.querySelector(".onboarding-actions").getBoundingClientRect();
        const card = document.querySelector(".onboarding-card").getBoundingClientRect();
        ({
          size: [innerWidth, innerHeight],
          last: rows.at(-1).querySelector("strong, span, b")?.textContent.trim() ?? rows.at(-1).textContent.trim(),
          overlap: Math.max(0, Math.round(last.bottom - actions.top)),
          inCard: card.bottom <= innerHeight + 0.5,
        });
      }`)),
      };
    }
    result.clear = clear;
    process.stdout.write(`FIT ${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(String(error));
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
void main();
