import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

// What the page measures of each conversation's card: where it and its ×,
// its Send and its questions sit against the conversation, and how far its
// questions are scrolled.
const MEASURE = `(() => {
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

async function main() {
  app.setPath("userData", join(dirname(process.argv.at(-1) ?? ""), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 1700,
    height: 980,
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
    await frame();
    await page.executeJavaScript(
      `[...document.querySelectorAll("#approval button")].find((b) => b.textContent.startsWith("Details")).click()`,
    );
    await frame();
    const before = await page.executeJavaScript(MEASURE);
    // The wheel over its questions, as a person turns it.
    const { x, y } = before.three.middle;
    page.sendInputEvent({ type: "mouseMove", x, y });
    page.sendInputEvent({ type: "mouseWheel", x, y, deltaX: 0, deltaY: -240 });
    for (let wait = 0; wait < 10; wait += 1) await frame();
    const wheeled = await page.executeJavaScript(MEASURE);
    // Back to the top, then the keys onto the last question's last option.
    await page.executeJavaScript(`document.querySelector("#three .question-body").scrollTop = 0`);
    const focused = await page.executeJavaScript(`(() => {
      const rows = document.querySelectorAll("#three .question-row");
      const last = rows[rows.length - 1];
      last.focus();
      const r = last.getBoundingClientRect();
      const b = document.querySelector("#three .question-body").getBoundingClientRect();
      return { inView: r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5 };
    })()`);
    process.stdout.write(`LAYOUT ${JSON.stringify({ before, wheeled, focused })}\n`);
  } catch (error) {
    process.stderr.write(`${String(error)}\n`);
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
void main();
