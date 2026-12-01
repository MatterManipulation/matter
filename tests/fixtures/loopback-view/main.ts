// The shell's views of another computer's `localhost`, on a real Electron:
// Matter's window stands in as a page that draws one `<webview>`, admitted
// and guarded by `LoopbackViews`, its session routed to the listener the test
// runs. Each step's outcome is written as one JSON line on stdout.
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Redacted from "effect/Redacted";
import { app, BrowserWindow, type WebContents } from "electron";
import { loopbackPartition } from "../../../src/sdk/loopback.ts";
import { LoopbackViews } from "../../../src/shell/loopback-views.ts";

const env = (name: string) => process.env[`LOOPBACK_${name}`] ?? "";
const computer = env("COMPUTER");
const listener = Number(env("LISTENER"));
const page = env("PAGE");
/** A public name, which this Chromium alone resolves to 127.0.0.1: a request
 * to it goes direct, as any public site's does, and reaches the test's own
 * dev server, which counts it. */
const away = env("PUBLIC");
app.commandLine.appendSwitch("host-resolver-rules", `MAP ${new URL(away).hostname} 127.0.0.1`);
const said = (step: string, value: unknown) =>
  process.stdout.write(`${JSON.stringify({ step, value })}\n`);

app.setPath("userData", env("USER_DATA"));
const runtime = ManagedRuntime.make(LoopbackViews.layer(Redacted.make(env("CREDENTIAL"))));

const until = async <A>(check: () => Promise<A | undefined>, ms = 10_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return undefined;
};

void app.whenReady().then(async () => {
  const views = await runtime.runPromise(LoopbackViews);
  await runtime.runPromise(views.route({ computer, port: listener }));
  const window = new BrowserWindow({
    show: true,
    width: 800,
    height: 600,
    webPreferences: { webviewTag: true, sandbox: true, contextIsolation: true },
  });
  const admitted: { src: string; admitted: boolean; sandbox: unknown }[] = [];
  window.webContents.on("will-attach-webview", (event, preferences, params) => {
    const ok = views.admit(preferences, params);
    admitted.push({ src: params.src ?? "", admitted: ok, sandbox: preferences.sandbox });
    if (!ok) event.preventDefault();
  });
  views.embed(window.webContents);
  const guests: WebContents[] = [];
  window.webContents.on("did-attach-webview", (_event, guest) => guests.push(guest));
  const partition = loopbackPartition(computer);
  await window.loadURL(
    `data:text/html,${encodeURIComponent(
      `<!doctype html><body><webview id="view" partition="${partition}" src="${env("FIRST")}" style="width:600px;height:400px"></webview></body>`,
    )}`,
  );
  const guest = await until(async () => guests[0]);
  if (!guest) return finish();
  const read = (code: string) => guest.executeJavaScript(code) as Promise<unknown>;
  said(
    "socket",
    await until(async () => {
      const text = await read("document.body?.dataset.socket").catch(() => undefined);
      return typeof text === "string" && text ? text : undefined;
    }),
  );
  said("location", guest.getURL());
  said(
    "unspecified socket",
    await until(async () => {
      const text = await read("document.body?.dataset.unspecified").catch(() => undefined);
      return typeof text === "string" && text ? text : undefined;
    }, 5_000),
  );
  await read(`location.href = "http://0.0.0.0:" + location.port + "/later"`).catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  said("later", guest.getURL());
  // A page where nothing answers there fails to load, as the view hears it.
  const loadFailures: { url: string; code: number }[] = [];
  guest.on("did-fail-load", (_event, code, _description, url, isMainFrame) => {
    if (isMainFrame) loadFailures.push({ url, code });
  });
  await window.webContents.executeJavaScript(
    `document.getElementById("view").src = ${JSON.stringify(`http://localhost:${env("CLOSED")}/`)}; 1`,
  );
  await new Promise((resolve) => setTimeout(resolve, 2000));
  said("load failures", loadFailures);
  await window.webContents.executeJavaScript(
    `document.getElementById("view").src = ${JSON.stringify(page)}; 1`,
  );
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await window.webContents.executeJavaScript(
    `document.getElementById("view").src = ${JSON.stringify(page)}; 1`,
  );
  await new Promise((resolve) => setTimeout(resolve, 1500));
  said("notification", await read("Notification.requestPermission()"));
  said("popup", await read("window.open('http://localhost:1/') === null"));
  // A public site top-level, four ways: the page's own navigation, a
  // redirect, and the embedder's `src` and `loadURL`, as quark code in
  // Matter's page could. Each time the view is put back on loopback after.
  const embedder = (code: string) => window.webContents.executeJavaScript(code) as Promise<unknown>;
  const view = 'document.getElementById("view")';
  const tries: Record<string, () => Promise<unknown>> = {
    own: () => read(`location.href = ${JSON.stringify(`${away}/own`)}`),
    redirect: () => read(`location.href = "/away"`),
    src: () => embedder(`${view}.src = ${JSON.stringify(`${away}/src`)}; 1`),
    load: () =>
      embedder(`${view}.loadURL(${JSON.stringify(`${away}/load`)}).then(() => 1, () => 0)`),
  };
  for (const [name, attempt] of Object.entries(tries)) {
    await attempt().catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    said(`left by ${name}`, guest.getURL());
    await embedder(`${view}.src = ${JSON.stringify(page)}; 1`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  said("back", guest.getURL());
  // A blank document the page goes to itself never asks main (Chromium commits
  // it in the page's own process): the one place it reaches, loading nothing.
  await read("location.href = 'about:blank'").catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 500));
  said("blank", guest.getURL());
  guest.goBack();
  await new Promise((resolve) => setTimeout(resolve, 1000));
  // A view of an address not written as loopback is never attached.
  await window.webContents.executeJavaScript(
    `(() => { const other = document.createElement("webview"); other.setAttribute("partition", ${JSON.stringify(partition)}); other.setAttribute("src", "http://example.com/"); document.body.append(other); return 1; })()`,
  );
  await new Promise((resolve) => setTimeout(resolve, 1000));
  said("admitted", admitted);
  // Routed no more, the session reaches nothing.
  await runtime.runPromise(views.route({ computer, port: null }));
  said(
    "unrouted fetch",
    await read(`fetch("/again").then(() => "answered", (error) => error.name)`),
  );
  finish();
});

function finish() {
  said("done", true);
  void runtime.dispose().finally(() => app.exit(0));
}
