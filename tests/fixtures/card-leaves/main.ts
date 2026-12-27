import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

// Where a row of the conversation is on screen, and where the message box's
// dock begins: before the card goes, as it goes, after a row came and went at
// the end, and after the agent's next words.
const MEASURE = `(() => {
  const row = (text) => [...document.querySelectorAll(".conversation-content [data-row]")]
    .find((each) => each.textContent.includes(text));
  const top = (text) => row(text)?.getBoundingClientRect().top ?? null;
  const bottom = (text) => row(text)?.getBoundingClientRect().bottom ?? null;
  return {
    answer: top("Answer 29."),
    question: top("Question 29"),
    next: bottom("Three files."),
    dock: document.querySelector(".conversation-dock").getBoundingClientRect().top,
    card: !!document.querySelector(".conversation-pending"),
    room: document.querySelector(".conversation-room").offsetHeight,
    top: document.querySelector(".conversation-transcript").scrollTop,
  };
})()`;

// A press in the conversation let go, then the view moved up by what the
// page did not write, as the scrollbar's thumb takes it, then a word on the
// answer's last line; where the view is in the next frame, after the glide's
// step in it.
const DRAG = `(async () => {
  const view = document.querySelector(".conversation-transcript");
  view.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
  view.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
  const before = view.scrollTop;
  view.scrollTop = before - 300;
  const top = view.scrollTop;
  [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Word").click();
  const stepped = await new Promise((done) => requestAnimationFrame(() => done(view.scrollTop)));
  return { before, top, stepped };
})()`;

async function main() {
  app.setPath("userData", join(dirname(process.argv.at(-1) ?? ""), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 900,
    height: 700,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  window.webContents.on("console-message", (event) => {
    process.stderr.write(`${event.message}\n`);
  });
  try {
    await window.loadFile(process.argv.at(-1) ?? "");
    const page = window.webContents;
    const frame = () => page.executeJavaScript("new Promise(requestAnimationFrame)");
    const frames = async (count: number) => {
      for (let at = 0; at < count; at++) await frame();
    };
    const press = (name: string) =>
      page.executeJavaScript(
        `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(name)}).click()`,
      );
    const measureAt = async (scale: number) => {
      if (scale !== 1) {
        page.debugger.attach("1.3");
        await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
          width: 900,
          height: 700,
          deviceScaleFactor: scale,
          mobile: false,
        });
        await window.loadFile(process.argv.at(-1) ?? "");
      }
      await page.insertCSS("* { animation: none !important; transition: none !important; }");
      await frames(10);
      const dpr = await page.executeJavaScript("window.devicePixelRatio");
      const asked = await page.executeJavaScript(MEASURE);
      await press("Answer");
      // The frame the card goes in, as drawn, and once all has settled.
      await frame();
      const gone = await page.executeJavaScript(MEASURE);
      await frames(30);
      const settled = await page.executeJavaScript(MEASURE);
      await press("Flicker");
      await frames(30);
      const flickered = await page.executeJavaScript(MEASURE);
      // The person scrolls down as far as the room left under the kept row goes.
      await page.executeJavaScript(
        `(() => { const view = document.querySelector(".conversation-transcript"); view.scrollTop = view.scrollHeight; })()`,
      );
      await frames(30);
      const down = await page.executeJavaScript(MEASURE);
      await press("More");
      await frames(60);
      const more = await page.executeJavaScript(MEASURE);
      // The person drags the scrollbar's thumb up quickly as words come: the
      // press lets go before the drag's scroll is reported, and a word is
      // drawn before the next frame.
      await press("Word");
      await frames(30);
      const drag = await page.executeJavaScript(DRAG);
      return { dpr, asked, gone, settled, flickered, down, more, drag };
    };
    const runs = { 1: await measureAt(1), 3: await measureAt(3) };
    process.stdout.write(`LAYOUT ${JSON.stringify(runs)}\n`);
  } catch (error) {
    process.stderr.write(`${String(error)}\n`);
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
void main();
