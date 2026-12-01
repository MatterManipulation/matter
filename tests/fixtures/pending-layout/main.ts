import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

// What the page measures of each panel: its title's lines, whether any of
// it is cut, and where whose it is sits; and the approval's buttons before
// and after its line arrives.
const MEASURE = `(() => {
  const of = (id) => {
    const column = document.getElementById(id);
    const title = column.querySelector(".conversation-pending-title");
    const whose = column.querySelector(".conversation-pending-whose");
    const t = title.getBoundingClientRect(), w = whose.getBoundingClientRect();
    const lines = Math.round(t.height / parseFloat(getComputedStyle(title).lineHeight));
    return {
      lines,
      cut: title.scrollWidth > title.clientWidth + 1 || getComputedStyle(title).textOverflow === "ellipsis" && title.scrollWidth > title.clientWidth,
      whoseUnder: w.top >= t.bottom - 1,
      whoseBeside: Math.abs(w.top - t.top) < 2 && w.left >= t.right - 1,
    };
  };
  const allow = () => {
    const button = [...document.querySelectorAll("#wide-approval button")].find((b) => b.textContent.trim() === "Allow");
    return button.getBoundingClientRect().toJSON();
  };
  // The tool beside a call's line: whole (nothing cut or hidden), inside its
  // panel, and where it goes (beside the line wide, under it narrow).
  const tool = (id) => {
    const column = document.getElementById(id);
    const panel = column.querySelector(".conversation-pending").getBoundingClientRect();
    const title = column.querySelector(".conversation-pending-title").getBoundingClientRect();
    const span = column.querySelector(".conversation-pending-tool");
    const r = span.getBoundingClientRect();
    return {
      text: span.textContent,
      whole: span.scrollWidth <= span.clientWidth + 1 && span.scrollHeight <= span.clientHeight + 1 && r.width > 0,
      inside: r.left >= panel.left - 1 && r.right <= panel.right + 1,
      under: r.top >= title.bottom - 1,
    };
  };
  const title = () => document.querySelector("#wide-approval .conversation-pending-title").textContent;
  return { narrow: of("narrow-card"), wide: of("wide-card"), allow: allow(), title: title(),
    helperWide: tool("wide-helper"), helperNarrow: tool("narrow-helper"),
    aside: document.querySelector("#wide-approval .conversation-pending-tool")?.textContent ?? null };
})()`;

async function main() {
  app.setPath("userData", join(dirname(process.argv.at(-1) ?? ""), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 1200,
    height: 900,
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
    const before = await page.executeJavaScript(MEASURE);
    await page.executeJavaScript(
      `[...document.querySelectorAll("button")].find((b) => b.textContent === "Describe").click()`,
    );
    await frame();
    const after = await page.executeJavaScript(MEASURE);
    process.stdout.write(`LAYOUT ${JSON.stringify({ before, after })}\n`);
  } catch (error) {
    process.stderr.write(`${String(error)}\n`);
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
void main();
