// An agent's page in a sandboxed frame, as a paired device holds one, served
// over HTTP with its policy to a page under Matter's own rule for frames.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { app, BrowserWindow } from "electron";
import { framedPage } from "../../../src/contract/page-document.ts";
import { paletteTheme } from "../../../src/sdk/pages.ts";
import { appearanceSnapshot } from "../../appearance-fixture.ts";

const PAGE = `<div id="box" style="height: 120px">Chart</div><script>
  const tries = {
    fetch: () => fetch("/leak?fetch"),
    image: () => new Promise((done, fail) => { const i = new Image(); i.onload = done; i.onerror = fail; i.src = "/leak?image"; }),
    storage: async () => localStorage.length,
    parent: async () => parent.document.title,
  };
  window.reached = Promise.all(Object.entries(tries).map(([name, run]) => run().then(() => [name], () => []))).then((all) => all.flat());
</script>`;

app.whenReady().then(async () => {
  const theme = paletteTheme(appearanceSnapshot().themes[0].palette);
  const { html, policy } = framedPage(PAGE, theme, { font: "instrument-sans", shape: "rounded" });
  const leaks: string[] = [];
  const server = createServer((request, response) => {
    if (request.url === "/page") {
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.setHeader("content-security-policy", policy);
      return response.end(html);
    }
    if (request.url?.startsWith("/leak")) leaks.push(request.url);
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.setHeader("content-security-policy", `frame-src ${origin()}/page`);
    response.end(
      `<!doctype html><title>Matter</title><script>heard = []; addEventListener("message", ({ data }) => heard.push(data.matterPage));</script><iframe sandbox="allow-scripts" src="/page" style="width: 360px; height: 500px; border: 0"></iframe>`,
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const origin = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const window = new BrowserWindow({ show: true, width: 500, height: 700 });
  const { webContents } = window;
  await window.loadURL(`${origin()}/`);
  const frame = webContents.mainFrame.frames[0];
  if (!frame) throw new Error("No frame");
  /** What Matter's page has heard once it has heard `kind`, the last height among it. */
  const heard = async (kind: string, height?: number): Promise<unknown> => {
    for (let tries = 0; tries < 100; tries++) {
      const words: { kind: string; height?: number }[] =
        await webContents.executeJavaScript("heard");
      const last = words.findLast((word) => word.kind === kind);
      if (last && (height === undefined || last.height === height)) return last;
      await new Promise((done) => setTimeout(done, 50));
    }
    return webContents.executeJavaScript("heard");
  };
  const short = await heard("height", 120);
  await frame.executeJavaScript('box.style.height = "900px"');
  const tall = await heard("height", 900);
  await frame.executeJavaScript('box.style.height = "80px"');
  const shrunk = await heard("height", 80);
  // Through DevTools: `sendInputEvent` never reaches a frame of another process.
  const { debugger: tools } = webContents;
  tools.attach();
  const mouse = (type: string, more: object = {}) =>
    tools.sendCommand("Input.dispatchMouseEvent", { type, x: 60, y: 60, ...more });
  await mouse("mouseWheel", { deltaX: 0, deltaY: 40 });
  const wheel = await heard("wheel");
  await mouse("mousePressed", { button: "left", clickCount: 1 });
  await mouse("mouseReleased", { button: "left", clickCount: 1 });
  await tools.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape" });
  const escaped = await heard("escape");
  const reached = await frame.executeJavaScript("reached");
  await frame.executeJavaScript('void (location.href = "/leak?navigate")');
  await new Promise((done) => setTimeout(done, 300));
  const said = JSON.stringify({ short, tall, shrunk, wheel, escaped, reached, leaks });
  process.stdout.write(`${said}\n`, () => app.exit(0));
});
