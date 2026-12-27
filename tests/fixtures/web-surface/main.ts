// An Electron main that hosts web surfaces in a window, as Matter's
// main does, and asks of them what a quark would, by the scenario SCENARIO
// names: what each step answered goes to stdout as one JSON line. Run by
// web-surface-electron.test.ts.
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import {
  app,
  BrowserWindow,
  dialog,
  nativeImage,
  session,
  type WebContents,
  webContents,
} from "electron";
import type { DeskRaise } from "../../../src/contract/desk.ts";
import { Connections } from "../../../src/door/connections.ts";
import type { MatterFailure } from "../../../src/sdk/coded-error.ts";
import { PAGES_PARTITION, type PageTheme } from "../../../src/sdk/pages.ts";
import { WEB_LIMITS, type WebEvent, type WebRequest } from "../../../src/sdk/web.ts";
import { WebRoutes } from "../../../src/server/web-routes.ts";
import { DeskLink } from "../../../src/shell/desk-link.ts";
import { webDesk, webPagesLayer } from "../../../src/shell/electron-web-desk.ts";
import { LoopbackViews } from "../../../src/shell/loopback-views.ts";
import { MainWindow } from "../../../src/shell/main-window.ts";
import type { PageLook } from "../../../src/shell/page-faces.ts";
import { Recorders } from "../../../src/shell/recorder.ts";
import { partitionOf } from "../../../src/shell/web-rules.ts";
import { WebPages } from "../../../src/shell/web-surfaces.ts";
import { LOOK } from "../../desk-link-fake.ts";
import { holder } from "./holder.ts";
import { placement } from "./placement.ts";

const env = (name: string) => process.env[name] ?? "";
const PROFILE = { id: "6f1c2a1e-6c5a-4a8e-9f3e-0d6c1d2b3a4f", kind: "persistent" } as const;
/** Deadlines diagnose a missing signal; they never pace a successful scenario. */
async function deadline<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out waiting for ${what}`)), 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
function nextEvent(
  source: NodeJS.EventEmitter,
  name: string,
  what: string,
  accepts: (...args: unknown[]) => boolean = () => true,
) {
  let listener: (...args: unknown[]) => void;
  const work = new Promise<void>((resolve) => {
    listener = (...args) => {
      if (accepts(...args)) resolve();
    };
    source.on(name, listener);
  });
  return deadline(work, what).finally(() => source.removeListener(name, listener));
}
/** Arm in the renderer before sending input; acknowledge only after its DOM handler ran. */
async function pageSignal(page: WebContents, event: string, condition = "true") {
  await deadline(
    page.executeJavaScript(`window.fixtureSignal = new Promise(resolve => {
    const heard = e => { if (${condition}) { document.removeEventListener(${JSON.stringify(event)}, heard, true); resolve(true); } };
    document.addEventListener(${JSON.stringify(event)}, heard, true);
  }); 1`),
    `arming ${event}`,
  );
  return () =>
    deadline(page.executeJavaScript("window.fixtureSignal"), `page ${event}: ${condition}`);
}
/** Two frame callbacks put the mutation through layout and a paint before capture/input. */
const painted = (page: WebContents) =>
  deadline(
    page.executeJavaScript(
      "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))",
    ),
    "page paint",
  );
/** Blocked keys never reach the DOM; Electron acknowledges the rejected keyDown instead. */
function blockedKey(page: WebContents, key: string) {
  let listener: (_event: Electron.Event, input: Electron.Input) => void;
  const work = new Promise<void>((resolve) => {
    listener = (_event, input) => {
      if (input.type === "keyDown" && input.key.toLowerCase() === key) resolve();
    };
    page.on("before-input-event", listener);
  });
  return deadline(work, `Electron rejected keyDown ${key}`).finally(() =>
    page.removeListener("before-input-event", listener),
  );
}
app.dock?.hide();
/** Every box Electron would show over Matter's window, answered Cancel here
 * rather than drawn on the screen of whoever runs the test. */
const boxes: string[] = [];
dialog.showMessageBox = ((...args: unknown[]) => {
  const options = args.find((each) => typeof each === "object" && each && "message" in each);
  boxes.push(String((options as { message?: string } | undefined)?.message));
  return Promise.resolve({ response: 1, checkboxChecked: false });
}) as typeof dialog.showMessageBox;
app
  .whenReady()
  .then(async () => {
    const identity = { id: "pages", installation: "inst1", revision: "r1" };
    const other = { id: "notes", installation: "inst2", revision: "r1" };
    const events: WebEvent[] = [];
    const changes = new EventEmitter();
    app.on("browser-window-created", () => changes.emit("change"));
    app.on("web-contents-created", (_event, contents) => {
      const signals: NodeJS.EventEmitter = contents;
      for (const name of [
        "did-finish-load",
        "did-frame-finish-load",
        "did-navigate",
        "destroyed",
      ] as const)
        signals.on(name, () => changes.emit("change"));
    });
    const until = async (done: () => boolean, what: string) => {
      let check: () => void;
      const work = new Promise<void>((resolve) => {
        check = () => {
          if (done()) resolve();
        };
        changes.on("change", check);
        check();
      });
      await deadline(work, what).finally(() => changes.removeListener("change", check));
    };
    const shellKeys: unknown[] = [];
    // Main's own services, as main builds them: Matter's window, its pages and
    // the web surfaces, over a home of the scenario's own, and the server's
    // side that hears them.
    // The desk's link, as main joins its two sides in one process: what the
    // shell says reaches the server's routes.
    const saidToRoutes = Layer.effect(
      DeskLink,
      Effect.map(WebRoutes, (routes) =>
        DeskLink.of({
          raise: {
            web: (event) => Effect.sync(() => routes.said(event)),
            presence: () => Effect.void,
          } as Partial<DeskRaise<MatterFailure>> as DeskRaise<MatterFailure>,
          tell: (told) => void Effect.runFork(told),
          serve: () => Effect.void,
        }),
      ),
    );
    const runtime = ManagedRuntime.make(
      webPagesLayer(env("HOME_DIR"), env("FONTS_DIR")).pipe(
        Layer.provideMerge(Recorders.layer),
        Layer.provideMerge(LoopbackViews.layer(Redacted.make("no views here"))),
        Layer.provideMerge(
          MainWindow.layer(
            { now: () => false, changes: () => () => {} },
            () => {},
            () => false,
          ),
        ),
        Layer.provideMerge(saidToRoutes),
        Layer.provideMerge(WebRoutes.layer),
        Layer.provideMerge(Connections.layer),
      ),
    );
    const window: BrowserWindow = await runtime.runPromise(
      MainWindow.use((main) =>
        Effect.andThen(
          main.paint(LOOK),
          main.open(() => {
            const made = new BrowserWindow({
              show: env("EMBEDDER") === "engine",
              width: 900,
              height: 700,
              webPreferences: { webviewTag: true, sandbox: true, contextIsolation: true },
            });
            // As main's pushes reach Matter's page through its bridge.
            const send = made.webContents.send.bind(made.webContents);
            made.webContents.send = (channel: string, ...args: unknown[]) => {
              if (channel === "matter.web.onShortcut") {
                shellKeys.push({ handle: args[0], press: args[1] });
                changes.emit("change");
              } else if (channel === "matter.web.onRecording")
                void made.webContents.executeJavaScript(
                  `window.recording?.(${JSON.stringify(args[0])}, ${JSON.stringify(args[1])}); 1`,
                );
              else if (channel === "matter.web.onFocusBack")
                void made.webContents.executeJavaScript(
                  `window.focusBack?.(${JSON.stringify(args[0])}); 1`,
                );
              else send(channel, ...args);
            };
            return made;
          }),
        ),
      ),
    );
    const desk = runtime.runSync(webDesk);
    // The window's connection, as main opens one per document of its page:
    // what only the window is asked reaches it, and pages it shows live in
    // it until the page commits another document, as the server says.
    const openWindowConnection = () => {
      const scope = runtime.runSync(Scope.make());
      const connection = runtime.runSync(
        Connections.use((connections) =>
          connections.open("window", {
            send: (path, args) => {
              if (window.isDestroyed()) return false;
              window.webContents.send(path, ...args);
              return true;
            },
            ask: (path) => Effect.die(new Error(`The window isn't asked ${path}`)),
            presence: () => ({ visible: window.isVisible(), focused: window.isFocused() }),
            report: () => {},
          }),
        ).pipe(Scope.provide(scope)),
      );
      runtime.runSync(
        Scope.addFinalizer(scope, desk.gone({ kind: "connection", connection: connection.id })),
      );
      return { scope, connection };
    };
    let windowConnection = openWindowConnection();
    window.webContents.on("did-navigate", () => {
      const last = windowConnection;
      windowConnection = openWindowConnection();
      runtime.runSync(Scope.close(last.scope, Exit.void));
    });
    const asWindow = (html: string, theme: PageTheme, look: PageLook) =>
      desk.showPage({ asker: windowConnection.connection.id, html, theme, look });
    const pages = runtime.runSync(WebPages);
    const surfaces = {
      admit: (...args: Parameters<typeof pages.admit>) => runtime.runSync(pages.admit(...args)),
      takeShortcuts: (keys: string[]) => runtime.runSync(pages.takeShortcuts(keys)),
      shown: (input: Parameters<typeof pages.shown>[0]) => runtime.runSync(pages.shown(input)),
      take: (input: Parameters<typeof pages.take>[0]) => runtime.runSync(pages.take(input)),
    };
    /** As a quark's run asks (`host-ports.ts`, `process-natives.ts`): each
     * process's pages under a run of their own, heard while it runs and gone
     * as its scope ends, and a request stopped by its call's end as a run's is. */
    const opened = new Map<string, { scope: Scope.Closeable; run: string }>();
    const keyOf = (who: typeof identity) => `${who.id} ${who.installation} ${who.revision}`;
    const runOf = (who: typeof identity) => {
      const found = opened.get(keyOf(who));
      if (found) return found.run;
      const scope = runtime.runSync(Scope.make());
      const run = `run-${opened.size + 1}`;
      runtime.runSync(
        Scope.provide(scope)(
          Effect.gen(function* () {
            yield* (yield* WebRoutes).route(run, (event) => {
              events.push(event);
              changes.emit("change");
            });
            yield* Effect.addFinalizer(() => desk.gone({ kind: "run", run }));
          }),
        ),
      );
      opened.set(keyOf(who), { scope, run });
      return run;
    };
    const aborted = (signal: AbortSignal) =>
      Effect.callback<void>((resume) => {
        if (signal.aborted) return resume(Effect.void);
        signal.addEventListener("abort", () => resume(Effect.void), { once: true });
      });
    const web = {
      /** Its process ended: its pages close with their scope. */
      release: (who: typeof identity) => {
        const found = opened.get(keyOf(who));
        if (!found) return;
        opened.delete(keyOf(who));
        void runtime.runPromise(Scope.close(found.scope, Exit.void));
      },
      request: (who: typeof identity, request: WebRequest, signal: AbortSignal, person: boolean) =>
        runtime.runPromise(
          Effect.gen(function* () {
            const stopped = () =>
              Object.assign(new Error("The call was stopped."), { code: "ABORTED" });
            // A call that ended first sends nothing; a command sent goes to its
            // end; anything else still on its way stops with its call.
            if (signal.aborted) return yield* Effect.fail(stopped());
            const asked = desk.request({ run: runOf(who), identity: who, request, person });
            if (request.op === "dispatch") return yield* asked;
            return yield* Effect.raceFirst(
              asked,
              Effect.andThen(aborted(signal), Effect.fail(stopped())),
            );
          }),
        ),
    };
    window.webContents.on("will-attach-webview", (event, preferences, params) => {
      if (!surfaces.admit(preferences, params)) event.preventDefault();
    });
    const run = (
      request: WebRequest,
      who = identity,
      signal = new AbortController().signal,
      person = false,
    ) => web.request(who, request, signal, person);
    const outcome = (work: Promise<unknown>) =>
      work.then(
        (value) => ({ value }),
        (error: { code?: string }) => ({ code: error.code ?? String(error) }),
      );
    const handle = (await run({ op: "create", profile: PROFILE })) as string;
    const state = () => {
      const last = events.findLast(
        (event) => event.type === "state" && event.state.handle === handle,
      );
      return last?.type === "state" ? last.state : undefined;
    };
    const revision = () => state()?.revision ?? "";
    // Matter's page, its surface drawn with Matter's own styles over a dark window,
    // away from its corner, as a quark's window draws it.
    // Glass reads the depth tokens, loaded before its surfaces as in index.css.
    const styles = [
      "web-surface.css",
      ...(env("EMBEDDER") === "engine"
        ? ["tokens.css", "floating-window.css", "glass.css", "../matter.css"]
        : []),
    ]
      .map((file) => readFileSync(resolve("src/renderer/styles", file), "utf8"))
      .join("\n");
    if (env("EMBEDDER") !== "plain") {
      // The covered SDK component, or the fixture's stationary guest and window bands.
      const page = resolve(env("HOME_DIR"), "matter-page.html");
      // The returns scenario must miss native window focus too; install this
      // before the page engine's listener on the same window target.
      const unheardFocus =
        env("SCENARIO") === "returns"
          ? 'window.addEventListener("blur", e => e.stopImmediatePropagation());'
          : "";
      writeFileSync(
        page,
        `<style>body{margin:0;background:#000}${styles}</style><div id=root></div><script>${unheardFocus}window.HANDLE=${JSON.stringify(handle)}; window.matter = { web: { onShortcut: () => () => {}, shortcuts: async () => {}, shown: async input => { (window.shown ??= []).push(input); }, take: async () => {}, onFocusBack: (listener) => { window.focusBack = listener; return () => {}; }, onRecording: (listener) => { window.recording = listener; return () => {}; } } };</script><script>${readFileSync(env("PAGE_BUNDLE"), "utf8")}</script>`,
      );
      await window.loadFile(page);
    } else
      await window.loadURL(
        `data:text/html,${encodeURIComponent(
          `<style>body{margin:0;background:#000}${styles}</style><webview class="matter-web-page-guest" partition="matter-web:${handle}" src="about:blank" style="position:absolute;left:50px;top:40px;width:800px;height:600px"></webview><input id=matter-field aria-label="Matter's own field" style="position:absolute;left:0;top:0;width:40px">`,
        )}`,
      );
    await until(() => state()?.attached === true, "attached");
    const send = (method: string, params: Record<string, unknown> = {}, who = identity) =>
      outcome(
        run(
          {
            op: "dispatch",
            handle,
            dispatch: { expectedRevision: revision(), command: { kind: "cdp", method, params } },
          },
          who,
        ),
      );
    const evaluate = async (expression: string) =>
      (
        (await send("Runtime.evaluate", { expression, returnByValue: true })) as {
          value?: { result: { value: unknown } };
        }
      ).value?.result.value;
    /** Electron's completed load, followed by the document the quark observes. */
    const titled = async () => {
      const page = guest();
      if (page.isLoadingMainFrame()) await nextEvent(page, "did-finish-load", "fixture load");
      const title = await deadline(page.executeJavaScript("document.title"), "fixture title");
      if (title !== "Fixture") throw new Error(`Expected Fixture title, got ${title}`);
    };
    const guest = () => {
      const page = webContents.getAllWebContents().find((each) => each.getType() === "webview");
      if (!page) throw new Error("No guest");
      return page;
    };
    await send("Page.navigate", { url: env("PAGE_URL") });
    await until(
      () =>
        events.some(
          (event) =>
            event.type === "navigation" &&
            event.phase === "commit" &&
            event.url === env("PAGE_URL"),
        ),
      "loaded",
    );
    await titled();
    await painted(window.webContents);
    await painted(guest());
    /** A picture of the page, as its quark asks for one: its size, or the failure's code. */
    const pictured = async () => {
      const answer = (await outcome(
        run({
          op: "dispatch",
          handle,
          dispatch: { expectedRevision: revision(), command: { kind: "capture" } },
        } as WebRequest),
      )) as { value?: { width: number; height: number }; code?: string };
      return answer.value ? { width: answer.value.width, height: answer.value.height } : answer;
    };
    const scenarios: Record<string, () => Promise<object>> = {
      // Tab from Matter's own controls, through the page at its slot, and on.
      async tabOrder() {
        const host = window.webContents;
        const page = guest();
        await page.executeJavaScript(
          `document.body.innerHTML='<input id="first"><button id="last">Last</button>';1`,
        );
        window.show();
        window.focus();
        host.focus();
        await host.executeJavaScript(`document.getElementById('address').focus();1`);
        const where = async () => {
          const at = await host.executeJavaScript(
            `document.activeElement.tagName === 'WEBVIEW' ? 'guest' : document.activeElement.id || document.activeElement.tagName`,
          );
          return at === "guest"
            ? `guest:${await page.executeJavaScript("document.activeElement.id || document.activeElement.tagName")}`
            : at;
        };
        const tab = async (back: boolean) => {
          const inGuest = await host.executeJavaScript(
            "document.activeElement.tagName === 'WEBVIEW'",
          );
          const focused = inGuest ? page : host;
          const modifiers: "shift"[] = back ? ["shift"] : [];
          focused.sendInputEvent({ type: "keyDown", keyCode: "Tab", modifiers });
          focused.sendInputEvent({ type: "keyUp", keyCode: "Tab", modifiers });
          await painted(host);
          await painted(page);
          return where();
        };
        const forward = [await where()];
        for (let press = 0; press < 5; press++) forward.push(await tab(false));
        const backward = [await where()];
        for (let press = 0; press < 5; press++) backward.push(await tab(true));
        // The place draws a control over the page: after the page, and before it going back.
        await host.executeJavaScript("fixture.update({child:true});1");
        const withChild = { forward: [await where()], backward: [] as string[] };
        for (let press = 0; press < 6; press++) withChild.forward.push(await tab(false));
        withChild.backward.push(await where());
        for (let press = 0; press < 6; press++) withChild.backward.push(await tab(true));
        await host.executeJavaScript("fixture.update({child:false});1");
        return {
          forward,
          backward,
          withChild,
          typed: await page.executeJavaScript("first.value"),
        };
      },
      async shellShortcuts() {
        surfaces.takeShortcuts(["Mod+K"]);
        const page = guest();
        await evaluate(
          "window.heard=[];addEventListener('keydown',e=>{heard.push(e.key);e.preventDefault()});1",
        );
        const modifier = process.platform === "darwin" ? "meta" : "control";
        const ownKey =
          process.platform === "darwin" ? { meta: true as const } : { ctrl: true as const };
        const press = (repeat = false) =>
          page.sendInputEvent({
            type: "keyDown",
            keyCode: "k",
            modifiers: [modifier, ...(repeat ? ["isautorepeat" as const] : [])],
          });
        await run({
          op: "configure",
          handle,
          directives: { shortcuts: [{ key: "k", ...ownKey }] },
        });
        press();
        await until(
          () => events.some((event) => event.type === "shortcut"),
          "quark shortcut before shell",
        );
        const own = {
          quark: events.filter((event) => event.type === "shortcut").length,
          shell: shellKeys.length,
        };
        await run({ op: "configure", handle, directives: { shortcuts: [] } });
        press();
        press(true);
        await until(() => shellKeys.length === 1, "shell shortcut");
        const agent = await pageSignal(page, "keyup", "e.key === 'k'");
        const mods = process.platform === "darwin" ? 4 : 2;
        await send("Input.dispatchKeyEvent", {
          type: "keyDown",
          key: "k",
          code: "KeyK",
          modifiers: mods,
        });
        await send("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: "k",
          code: "KeyK",
          modifiers: mods,
        });
        await agent();
        const ordinary = await pageSignal(page, "keydown", "e.key === 'a'");
        page.sendInputEvent({ type: "keyDown", keyCode: "a" });
        await ordinary();
        const keys = await evaluate("heard");
        surfaces.takeShortcuts([]);
        const released = await pageSignal(page, "keydown", "e.key === 'k'");
        press();
        await released();
        const shell = [...shellKeys];
        const heard = await evaluate("heard");
        // The command key tapped twice in the page: Matter hears that key alone.
        const command = process.platform === "darwin" ? "Meta" : "Control";
        for (const _ of [1, 2]) {
          page.sendInputEvent({ type: "keyDown", keyCode: command });
          page.sendInputEvent({ type: "keyUp", keyCode: command });
        }
        await until(() => shellKeys.length === shell.length + 1, "command key twice");
        const tapped = shellKeys.at(-1);
        // Two Ctrl-clicks on the page: no double tap.
        const modifiers = [command === "Meta" ? ("meta" as const) : ("control" as const)];
        for (const _ of [1, 2]) {
          page.sendInputEvent({ type: "keyDown", keyCode: command });
          for (const type of ["mouseDown", "mouseUp"] as const)
            page.sendInputEvent({ type, x: 20, y: 20, button: "left", clickCount: 1, modifiers });
          page.sendInputEvent({ type: "keyUp", keyCode: command });
        }
        await new Promise((done) => setTimeout(done, 500));
        return {
          own,
          shell,
          keys,
          released: heard,
          tapped,
          untapped: shellKeys.length - shell.length - 1,
        };
      },
      async shown() {
        const before = state();
        surfaces.shown({ handle, shown: true });
        await until(() => state()?.shown === true, "shown state");
        const showing = state();
        surfaces.shown({ handle, shown: false });
        await until(() => state()?.shown === false, "parked state");
        const parked = state();
        const title = await evaluate("document.title");
        const never = (await run({ op: "create", profile: PROFILE })) as string;
        const refused = await outcome(
          run({
            op: "dispatch",
            handle: never,
            dispatch: {
              expectedRevision: "0",
              command: { kind: "cdp", method: "Runtime.evaluate", params: { expression: "1" } },
            },
          }),
        );
        return { before, showing, parked, title, refused };
      },
      placement: () =>
        placement({
          window,
          guest: guest(),
          state: () => ({
            revision: revision(),
            commits: events.filter(
              (event) => event.type === "navigation" && event.phase === "commit",
            ).length,
          }),
          capture: pictured,
        }),
      holder: () => holder({ window, guest: guest(), capture: pictured }),
      // What a quark's commands may reach.
      async scope() {
        const title = await evaluate("document.title");
        const refused = {
          browser: await send("Browser.getVersion"),
          target: await send("Target.getTargets"),
          storage: await send("Storage.clearDataForOrigin", { origin: "x", storageTypes: "all" }),
          downloads: await send("Page.setDownloadBehavior", { behavior: "allow" }),
          close: await send("Page.close"),
          reload: await send("Page.reload"),
          named: await send("Runtime.evaluate", { expression: "1", sessionId: "s" }),
          file: await send("Page.navigate", { url: "file:///etc/hosts" }),
          script: await send("Page.navigate", { url: "javascript:alert(1)" }),
        };
        // Another quark, which never had the handle's surface.
        const elsewhere = await send("Runtime.evaluate", { expression: "1" }, other);
        const closeElsewhere = await outcome(run({ op: "close", handle }, other));
        // A command for the surface as it was before it changed.
        const before = revision();
        await outcome(
          run({
            op: "dispatch",
            handle,
            dispatch: { expectedRevision: before, command: { kind: "reload" } },
          }),
        );
        await until(() => revision() !== before, "reloaded");
        await titled();
        const stale = await outcome(
          run({
            op: "dispatch",
            handle,
            dispatch: {
              expectedRevision: before,
              command: { kind: "cdp", method: "Runtime.evaluate", params: { expression: "1" } },
            },
          }),
        );
        // A call that ended before it went sends nothing.
        const stopped = new AbortController();
        stopped.abort();
        const cancelled = await outcome(
          run(
            {
              op: "dispatch",
              handle,
              dispatch: {
                expectedRevision: revision(),
                command: {
                  kind: "cdp",
                  method: "Runtime.evaluate",
                  params: { expression: "document.title = 'sent'" },
                },
              },
            },
            identity,
            stopped.signal,
          ),
        );
        // Matter's window, where the page draws nothing of its own.
        const behind = (
          await window.webContents.capturePage({ x: 700, y: 500, width: 4, height: 4 })
        ).toBitmap();
        const titleAfter = await evaluate("document.title");
        return {
          title,
          refused,
          elsewhere,
          closeElsewhere,
          stale,
          cancelled,
          titleAfter,
          behind: [behind[0], behind[1], behind[2]],
        };
      },
      // Whose input is whose.
      async provenance() {
        const before = revision();
        await send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: 5,
          y: 5,
          button: "left",
          clickCount: 1,
        });
        await send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: 5,
          y: 5,
          button: "left",
          clickCount: 1,
        });
        // Every kind of key and wheel event Matter sends is its own.
        await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "b", code: "KeyB" });
        await send("Input.dispatchKeyEvent", { type: "char", text: "b" });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: "b", code: "KeyB" });
        await send("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: 5,
          y: 5,
          deltaX: 0,
          deltaY: 40,
        });
        await send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: 5, y: 5 }],
        });
        await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        // A rendered frame follows the touch, so a late native echo cannot be missed.
        await painted(guest());
        const afterMatter = revision();
        const heardMatter = events.filter((event) => event.type === "input").length;
        guest()?.sendInputEvent({ type: "mouseDown", x: 7, y: 9, button: "left", clickCount: 1 });
        guest()?.sendInputEvent({ type: "mouseUp", x: 7, y: 9, button: "left", clickCount: 1 });
        await until(() => events.some((event) => event.type === "input"), "heard the person");
        const afterPerson = revision();
        surfaces.take({ handle, kind: "mouseWheel" });
        await until(
          () => events.some((event) => event.type === "input" && event.from === "cover"),
          "cover input",
        );
        const heard = events.flatMap((event) => (event.type === "input" ? [event] : []));
        return {
          what: heard.map(({ kind, from, at }) => ({ kind, from, at })),
          matterKept: afterMatter === before,
          heardMatter,
          personMoved: afterPerson !== afterMatter,
          coverMoved: revision() !== afterPerson,
          inputs: events.filter((event) => event.type === "input").length,
        };
      },
      // Where the page may go by itself, and what its windows do.
      async navigation() {
        const site = new URL(env("PAGE_URL")).origin;
        await outcome(
          run({
            op: "configure",
            handle,
            directives: { navigation: { kind: "sites", sites: [site] }, popups: "tab" },
          }),
        );
        await evaluate(`location.href = ${JSON.stringify(`${env("OTHER_SITE")}/`)}`);
        await until(
          () => events.filter((event) => event.type === "blocked").length === 1,
          "blocked initial site navigation",
        );
        const url = guest()?.getURL();
        // Anywhere but a denied site, its windows included.
        await outcome(
          run({
            op: "configure",
            handle,
            directives: { navigation: { kind: "any", except: [`${env("OTHER_SITE")}`] } },
          }),
        );
        await evaluate(`location.href = ${JSON.stringify(`${env("OTHER_SITE")}/denied`)}`);
        await until(
          () => events.filter((event) => event.type === "blocked").length === 2,
          "blocked excluded-site navigation",
        );
        await evaluate(`window.open(${JSON.stringify(`${env("OTHER_SITE")}/window`)}); 1`);
        await until(
          () => events.filter((event) => event.type === "blocked").length === 3,
          "blocked excluded-site popup",
        );
        const urlExcept = guest()?.getURL();
        await evaluate(`location.href = "ssh://example.com"`);
        await until(
          () => events.filter((event) => event.type === "blocked").length === 4,
          "blocked ssh navigation",
        );
        await evaluate(`location.href = "mailto:someone@example.com"`);
        await until(
          () => events.some((event) => event.type === "request"),
          "external-app request for mailto navigation",
        );
        await evaluate(`window.open(${JSON.stringify(`${site}/next`)}); 1`);
        await until(() => events.some((event) => event.type === "popup"), "tab popup for /next");
        return {
          url,
          urlExcept,
          blocked: events.flatMap((event) =>
            event.type === "blocked" ? [{ url: event.url, by: event.by }] : [],
          ),
          popups: events.flatMap((event) => (event.type === "popup" ? [event.url] : [])),
          requests: events.flatMap((event) => (event.type === "request" ? [event.request] : [])),
        };
      },
      // What a page asks, which only the quark that owns it answers, while it waits.
      async requests() {
        const ask = () =>
          evaluate("navigator.geolocation.getCurrentPosition(() => {}, () => {}); 1");
        await ask();
        await until(() => events.some((event) => event.type === "request"), "asked");
        const first = events.find((event) => event.type === "request");
        const id = first?.type === "request" ? first.request.id : "";
        const elsewhere = await outcome(
          run({ op: "answer", id, answer: { kind: "permission", allow: true } }, other),
        );
        const wrong = await outcome(
          run({ op: "answer", id, answer: { kind: "external-app", open: true } }),
        );
        const answered = await outcome(
          run({ op: "answer", id, answer: { kind: "permission", allow: false } }),
        );
        const again = await outcome(
          run({ op: "answer", id, answer: { kind: "permission", allow: false } }),
        );
        await ask();
        await until(
          () => events.filter((event) => event.type === "request").length === 2,
          "asked again",
        );
        const second = events.findLast((event) => event.type === "request");
        await outcome(
          run({
            op: "dispatch",
            handle,
            dispatch: { expectedRevision: revision(), command: { kind: "reload" } },
          }),
        );
        await until(() => events.some((event) => event.type === "request-ended"), "ended");
        const late = await outcome(
          run({
            op: "answer",
            id: second?.type === "request" ? second.request.id : "",
            answer: { kind: "permission", allow: true },
          }),
        );
        return {
          request: first?.type === "request" ? first.request : undefined,
          elsewhere,
          wrong,
          answered,
          again,
          late,
        };
      },
      // DevTools events of a domain enabled once, through a load in another site's process.
      async events() {
        await send("Page.enable");
        await send("Page.navigate", { url: `${env("OTHER_SITE")}/` });
        await until(
          () =>
            events.some(
              (event) =>
                event.type === "cdp" &&
                event.method === "Page.frameNavigated" &&
                JSON.stringify(event.params).includes(env("OTHER_SITE")),
            ),
          "heard the other site's load",
        );
        return { heard: true };
      },
      // A popup window's request, which ends with that window.
      async "popup-request"() {
        await outcome(run({ op: "configure", handle, directives: { popups: "window" } }));
        await evaluate(`window.open(location.href, "p", "width=300,height=300"); 1`);
        await until(() => BrowserWindow.getAllWindows().length === 2, "a popup window");
        const popup = BrowserWindow.getAllWindows().find((each) => each !== window);
        await until(() => popup?.webContents.getURL() === env("PAGE_URL"), "the popup loaded");
        await popup?.webContents.executeJavaScript(`location.href = "mailto:someone@example.com"`);
        await until(() => events.some((event) => event.type === "request"), "asked");
        const asked = events.find((event) => event.type === "request");
        const id = asked?.type === "request" ? asked.request.id : "";
        popup?.close();
        await until(() => events.some((event) => event.type === "request-ended"), "ended");
        const late = await outcome(
          run({ op: "answer", id, answer: { kind: "external-app", open: false } }),
        );
        return {
          late,
          guestDocument: state()?.document,
          request: asked?.type === "request" ? asked.request : undefined,
        };
      },
      // What shows where a page draws no background, and where it draws its own.
      async background() {
        const behind = async () =>
          [
            ...(
              await window.webContents.capturePage({ x: 700, y: 500, width: 4, height: 4 })
            ).toBitmap(),
          ]
            .slice(0, 3)
            .reverse();
        // Matter's black window shows through.
        const clear = await behind();
        // A fill the quark gives its surface in CSS.
        await window.webContents.executeJavaScript(
          `document.querySelector("webview").style.background = "#fff"; 1`,
        );
        await painted(window.webContents);
        const filled = await behind();
        await evaluate(`document.body.style.background = "rgb(0, 128, 0)"; 1`);
        await painted(guest());
        // The guest's frame reaches the window in a frame of the window's
        // own, or a few: read once it has, a frame at a time.
        let own = await behind();
        for (let frames = 0; frames < 120 && Math.abs((own[1] ?? 0) - 128) > 2; frames++) {
          await painted(window.webContents);
          own = await behind();
        }
        return { clear, filled, own };
      },
      // A command's keys, while the person's focus is in Matter's own page.
      async keys() {
        const host = window.webContents;
        await evaluate(
          `document.body.innerHTML = '<input id=field>'; window.heard = []; addEventListener("keydown", (e) => heard.push(e.key)); document.getElementById("field").focus(); 1`,
        );
        await host.executeJavaScript(`document.getElementById("matter-field").focus(); 1`);
        host.focus();
        const before = revision();
        const key = async (type: string, key: string, extra: object = {}) => {
          // Native sends return before Chromium applies the key. Text insertion
          // must follow ArrowLeft's DOM/default action, not just its IPC send.
          const heard =
            type === "keyUp"
              ? await pageSignal(guest(), "keyup", `e.key === ${JSON.stringify(key)}`)
              : undefined;
          const answer = await send("Input.dispatchKeyEvent", { type, key, ...extra });
          await heard?.();
          return answer;
        };
        await key("keyDown", "x", { text: "x" });
        await key("keyUp", "x");
        await key("rawKeyDown", "ArrowLeft");
        await key("keyUp", "ArrowLeft");
        await key("keyDown", "Enter", { text: "\r" });
        await key("keyUp", "Enter");
        await send("Input.insertText", { text: "yz" });
        const commands = await key("rawKeyDown", "", { commands: ["selectAll"] });
        const composition = await send("Input.imeSetComposition", {
          text: "q",
          selectionStart: 0,
          selectionEnd: 0,
        });
        // The person types on in Matter's field meanwhile.
        const hostTyped = await pageSignal(host, "keyup", 'e.key === "b"');
        host.sendInputEvent({ type: "keyDown", keyCode: "b" });
        host.sendInputEvent({ type: "char", keyCode: "b" });
        host.sendInputEvent({ type: "keyUp", keyCode: "b" });
        await hostTyped();
        return {
          field: await evaluate(`document.getElementById("field").value`),
          heard: await evaluate("heard"),
          matterField: await host.executeJavaScript(
            `document.getElementById("matter-field").value`,
          ),
          matterFocus: await host.executeJavaScript("document.activeElement.id"),
          moved: revision() !== before,
          commands,
          composition,
        };
      },
      // The person's keys while a command's press holds the window's focus.
      async held() {
        const host = window.webContents;
        const page = guest();
        await evaluate(
          `document.body.innerHTML = '<input id=field style="position:absolute;left:10px;top:10px;width:300px">'; 1`,
        );
        const where = async () => ({
          page: await evaluate(`document.getElementById("field").value`),
          matter: await host.executeJavaScript(`document.getElementById("matter-field").value`),
        });
        const press = async () => {
          await host.executeJavaScript(`document.getElementById("matter-field").focus(); 1`);
          await send("Input.dispatchMouseEvent", {
            type: "mousePressed",
            x: 60,
            y: 20,
            button: "left",
            clickCount: 1,
          });
          await send("Input.dispatchMouseEvent", {
            type: "mouseReleased",
            x: 60,
            y: 20,
            button: "left",
            clickCount: 1,
          });
        };
        // A key of the person's, as the window routes it to the page that has its focus.
        const personTypes = (key: string) => {
          page.sendInputEvent({ type: "keyDown", keyCode: key });
          page.sendInputEvent({ type: "char", keyCode: key });
          page.sendInputEvent({ type: "keyUp", keyCode: key });
        };
        // Matter's page takes the focus back, as WebSurface does under a cover;
        // a key of the person's that reached the page in between goes nowhere.
        const before = revision();
        await press();
        const droppedKey = blockedKey(page, "k");
        personTypes("k");
        await host.executeJavaScript(`document.getElementById("matter-field").focus(); 1`);
        await droppedKey;
        const dropped = { ...(await where()), moved: revision() !== before };
        // Once their own press is the page's latest input, their keys are its.
        await press();
        page.sendInputEvent({ type: "mouseDown", x: 60, y: 20, button: "left", clickCount: 1 });
        page.sendInputEvent({ type: "mouseUp", x: 60, y: 20, button: "left", clickCount: 1 });
        const typed = await pageSignal(page, "keyup", 'e.key === "m"');
        personTypes("m");
        await typed();
        return { dropped, theirs: await where() };
      },
      // Presses in a frame of another site, which go to that frame's own widget.
      async frames() {
        const page = guest();
        const frameLoaded = await pageSignal(page, "load", 'e.target.tagName === "IFRAME"');
        await evaluate(
          `document.body.innerHTML = '<iframe src="${env("OTHER_SITE")}/" style="position:absolute;left:100px;top:100px;width:300px;height:200px;border:0"></iframe>'; 1`,
        );
        await frameLoaded();
        await painted(page);
        const inputs = () => events.filter((event) => event.type === "input");
        const press = (button = "left") => ({ x: 150, y: 150, button, clickCount: 1 });
        // The person's press there, as the window routes it: no command of Matter's sent it.
        await page.debugger.sendCommand("Input.dispatchMouseEvent", {
          type: "mousePressed",
          ...press(),
        });
        await page.debugger.sendCommand("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          ...press(),
        });
        await until(() => inputs().length === 1, "frame press");
        const personPress = inputs().map(({ kind, from }) => ({ kind, from }));
        // An agent's click there, then a key of the person's in the hand-back's gap.
        const before = inputs().length;
        await send("Input.dispatchMouseEvent", { type: "mousePressed", ...press() });
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...press() });
        const keyDone = blockedKey(page, "k");
        page.sendInputEvent({ type: "keyDown", keyCode: "k" });
        page.sendInputEvent({ type: "char", keyCode: "k" });
        page.sendInputEvent({ type: "keyUp", keyCode: "k" });
        await keyDone;
        return { personPress, afterAgent: inputs().length - before };
      },
      // The person returns to typing after an agent's click, where Matter's page
      // heard no focus event: as on a Mac whose active app was another.
      async returns() {
        const host = window.webContents;
        const page = guest();
        await evaluate(`document.body.innerHTML = '<input id=field>'; 1`);
        // A person previously typed here: establish the host widget's focus too.
        // Focusing a DOM field in an unfocused, hidden host need not emit focusin.
        const initialFocus = await pageSignal(host, "focusin", 'e.target.id === "matter-field"');
        host.focus();
        // Suppress both renderer focus routes: this scenario proves main's
        // key-time return where neither notification reached Matter's page.
        await host.executeJavaScript(
          `document.addEventListener("focus", (e) => { if (e.target.tagName === "WEBVIEW") e.stopImmediatePropagation(); }, true); document.getElementById("matter-field").focus(); 1`,
        );
        await initialFocus();
        await send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: 20,
          y: 20,
          button: "left",
          clickCount: 1,
        });
        await send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: 20,
          y: 20,
          button: "left",
          clickCount: 1,
        });
        const taken = await host.executeJavaScript("document.activeElement.tagName");
        // Their first key, as the window routes it to the page it focused for the agent.
        const focusReturned = await pageSignal(host, "focusin", 'e.target.id === "matter-field"');
        const firstKey = blockedKey(page, "a");
        page.sendInputEvent({ type: "keyDown", keyCode: "a" });
        page.sendInputEvent({ type: "char", keyCode: "a" });
        page.sendInputEvent({ type: "keyUp", keyCode: "a" });
        await firstKey;
        await focusReturned();
        // Their next, as Matter's own page takes it.
        const hostTyped = await pageSignal(
          host,
          "input",
          'e.target.id === "matter-field" && e.data === "b"',
        );
        host.sendInputEvent({ type: "keyDown", keyCode: "b" });
        host.sendInputEvent({ type: "char", keyCode: "b" });
        host.sendInputEvent({ type: "keyUp", keyCode: "b" });
        await hostTyped();
        return {
          taken,
          matterField: await host.executeJavaScript(
            `document.getElementById("matter-field").value`,
          ),
          matterFocus: await host.executeJavaScript("document.activeElement.id"),
          page: await evaluate(`document.getElementById("field").value`),
        };
      },
      // Pictures of the page Matter takes itself, its window hidden and unfocused.
      async capture() {
        const capture = (command: object) =>
          outcome(
            run({
              op: "dispatch",
              handle,
              dispatch: { expectedRevision: revision(), command: { kind: "capture", ...command } },
            } as WebRequest),
          );
        const pixel = (answer: unknown, x: number, y: number) => {
          const value = (answer as { value?: { data: string; width: number } }).value;
          if (!value) return answer;
          const image = nativeImage.createFromBuffer(Buffer.from(value.data, "base64"));
          const { width } = image.getSize();
          const bitmap = image.toBitmap();
          const at = (y * width + x) * 4;
          return [bitmap[at + 2], bitmap[at + 1], bitmap[at], bitmap[at + 3]];
        };
        const size = (answer: unknown) => {
          const value = (answer as { value?: { width: number; height: number } }).value;
          return value ? { width: value.width, height: value.height } : answer;
        };
        await evaluate(`document.body.innerHTML = '<p>words</p>'; 1`);
        const whole = await capture({});
        const area = await capture({ rect: { x: 10, y: 10, width: 100, height: 50 } });
        const over = await capture({ background: "#204060" });
        return {
          whole: size(whole),
          wholeCorner: pixel(whole, 2, 2),
          area: size(area),
          overCorner: pixel(over, 2, 2),
          hidden: !window.isVisible(),
        };
      },
      // A page's dialogs, which its quark answers.
      async dialogs() {
        // Before the quark hears the page's dialogs, one is dismissed.
        const unheard = await evaluate(`confirm("Unheard?")`);
        await send("Page.enable");
        const opened = () =>
          events.filter(
            (event) => event.type === "cdp" && event.method === "Page.javascriptDialogOpening",
          );
        await evaluate(`setTimeout(() => { window.answered = confirm("Proceed?"); }, 0); 1`);
        await until(() => opened().length === 1, "the confirm");
        const confirmed = await send("Page.handleJavaScriptDialog", { accept: true });
        return {
          boxes,
          unheard,
          confirmed,
          answered: await evaluate("window.answered"),
        };
      },
      // A sign-in popup the page opened, through its opener going to another site.
      async "popup-outlives"() {
        await outcome(run({ op: "configure", handle, directives: { popups: "window" } }));
        await evaluate(`window.open(location.href, "p", "width=300,height=300"); 1`);
        await until(() => BrowserWindow.getAllWindows().length === 2, "a popup window");
        const popup = BrowserWindow.getAllWindows().find((each) => each !== window);
        await until(() => popup?.webContents.getURL() === env("PAGE_URL"), "the popup loaded");
        await send("Page.navigate", { url: `${env("OTHER_SITE")}/` });
        await until(() => guest()?.getURL() === `${env("OTHER_SITE")}/`, "the opener went");
        await titled();
        const outlivedNavigation = !!popup && !popup.isDestroyed();
        // Its window no longer draws the opener, as when the person switches tabs.
        await window.webContents.executeJavaScript(`document.querySelector("webview").remove(); 1`);
        await until(() => state()?.attached === false, "detached");
        // Let the host paint the removal before checking that the popup stayed open.
        await painted(window.webContents);
        const outlivedDetach = !!popup && !popup.isDestroyed();
        const popupClosed = popup
          ? nextEvent(popup, "closed", "popup closed with surface")
          : Promise.resolve();
        await outcome(run({ op: "close", handle }));
        await popupClosed;
        return {
          outlivedNavigation,
          outlivedDetach,
          closedWithSurface: !popup || popup.isDestroyed(),
        };
      },
      // What only main hears of the person's input: right-clicks and the quark's shortcuts.
      async forwards() {
        const page = guest();
        const configure = (directives: object) =>
          outcome(run({ op: "configure", handle, directives } as WebRequest));
        await configure({ shortcuts: [{ key: "l", meta: true }, { key: "F5" }] });
        await evaluate(
          `window.heard = []; addEventListener("keydown", (e) => heard.push(e.key)); document.body.innerHTML = '<a href="http://example.com/x" style="position:absolute;left:10px;top:10px;font-size:40px">Link</a><textarea style="position:absolute;left:10px;top:200px">helo wrld</textarea>'; 1`,
        );
        const plainHeard = await pageSignal(page, "keydown", 'e.key === "a"');
        page.sendInputEvent({ type: "keyDown", keyCode: "l", modifiers: ["meta"] });
        page.sendInputEvent({ type: "keyUp", keyCode: "l", modifiers: ["meta"] });
        page.sendInputEvent({ type: "keyDown", keyCode: "F5" });
        page.sendInputEvent({ type: "keyDown", keyCode: "F5", modifiers: ["isautorepeat"] });
        page.sendInputEvent({ type: "keyDown", keyCode: "a" });
        page.sendInputEvent({ type: "char", keyCode: "a" });
        await until(
          () => events.filter((event) => event.type === "shortcut").length >= 2,
          "the shortcuts",
        );
        await plainHeard();
        const commandHeard = await pageSignal(page, "keyup", 'e.key === "l"');
        // The quark's own Cmd+L, sent by a command, is the page's.
        await send("Input.dispatchKeyEvent", {
          type: "keyDown",
          key: "l",
          code: "KeyL",
          modifiers: 4,
        });
        await send("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: "l",
          code: "KeyL",
          modifiers: 4,
        });
        await commandHeard();
        const pageHeard = await evaluate("heard");
        const shortcuts = events.flatMap((event, at) =>
          event.type === "shortcut"
            ? [
                {
                  ...event,
                  inputFirst: events.slice(0, at).findLast((each) => each.type === "input"),
                },
              ]
            : [],
        );
        // Right-clicks, at the page's zoom, on a link, then on text selected in a field.
        await outcome(
          run({
            op: "dispatch",
            handle,
            dispatch: { expectedRevision: revision(), command: { kind: "zoom", factor: 1.5 } },
          }),
        );
        await painted(page);
        const rightClick = (x: number, y: number) => {
          page.sendInputEvent({ type: "mouseDown", x, y, button: "right", clickCount: 1 });
          page.sendInputEvent({ type: "mouseUp", x, y, button: "right", clickCount: 1 });
        };
        const menus = () => events.filter((event) => event.type === "context-menu");
        rightClick(30, 30);
        await until(() => menus().length === 1, "a menu on the link");
        const onLink = menus()[0];
        // A right-click a command sent is the quark's own.
        const commandMenu = nextEvent(page, "context-menu", "command context menu disposition");
        await send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: 20,
          y: 20,
          button: "right",
          clickCount: 1,
        });
        await send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: 20,
          y: 20,
          button: "right",
          clickCount: 1,
        });
        await commandMenu;
        const afterCommand = menus().length;
        await evaluate(`document.querySelector("textarea").select(); 1`);
        rightClick(40, 320);
        await until(() => menus().length === 2, "a menu on the field");
        const inField = menus()[1];
        return { shortcuts, pageHeard, onLink, afterCommand, inField };
      },
      // A person's wheel after an agent's click, then a key of theirs.
      async wheel() {
        const page = guest();
        await evaluate(
          `document.body.innerHTML = '<input id=field style="position:absolute;left:10px;top:10px;width:300px">'; 1`,
        );
        await send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: 60,
          y: 20,
          button: "left",
          clickCount: 1,
        });
        await send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: 60,
          y: 20,
          button: "left",
          clickCount: 1,
        });
        const wheelHeard = nextEvent(
          page,
          "input-event",
          "Electron wheel input",
          (_event, input) =>
            typeof input === "object" &&
            input !== null &&
            "type" in input &&
            input.type === "mouseWheel",
        );
        page.sendInputEvent({ type: "mouseWheel", x: 60, y: 20, deltaX: 0, deltaY: -40 });
        await wheelHeard;
        const keyDone = blockedKey(page, "k");
        page.sendInputEvent({ type: "keyDown", keyCode: "k" });
        page.sendInputEvent({ type: "char", keyCode: "k" });
        page.sendInputEvent({ type: "keyUp", keyCode: "k" });
        await keyDone;
        // A command's key goes down the same input pipe after theirs: once the
        // page has it, the field holds whatever of theirs got through first.
        const typed = await pageSignal(page, "keyup", 'e.key === "x"');
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: "x", text: "x" });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: "x" });
        await typed();
        return { page: await evaluate(`document.getElementById("field").value`) };
      },
      // Profiles: one cleared while a page is made in it, and many opened and closed.
      async profiles() {
        const cleared = { id: "0a1b2c3d-0000-4000-8000-000000000001", kind: "persistent" } as const;
        const first = (await run({ op: "create", profile: cleared })) as string;
        const clearing = outcome(run({ op: "clear-profile", profile: cleared }));
        const made = await outcome(run({ op: "create", profile: cleared }));
        await clearing;
        const second = (made as { value?: string }).value;
        // Clearing it again closes the page made meanwhile.
        await outcome(run({ op: "clear-profile", profile: cleared }));
        const closed = (id?: string) =>
          events.some((event) => event.type === "closed" && event.handle === id);
        // More profiles, one after another, than are open at once: each closed first.
        const many: unknown[] = [];
        for (let at = 0; at < 34; at++) {
          const id = `0a1b2c3d-0000-4000-8000-${String(at).padStart(12, "0")}`;
          const opened = await outcome(run({ op: "create", profile: { id, kind: "persistent" } }));
          many.push(opened);
          const value = (opened as { value?: string }).value;
          if (value) await outcome(run({ op: "close", handle: value }));
        }
        return {
          firstClosed: closed(first),
          secondMade: !!second,
          secondClosed: closed(second),
          refused: many.filter((each) => !(each as { value?: string }).value),
        };
      },
      // A guest DevTools couldn't attach to, then drawn again.
      async unattached() {
        const host = window.webContents;
        // The next guest's DevTools won't attach, once.
        let fail = true;
        app.prependListener("web-contents-created", (_event, contents) => {
          if (!fail || contents.getType() !== "webview") return;
          fail = false;
          contents.debugger.attach = () => {
            throw new Error("Not now");
          };
        });
        const again = (await run({ op: "create", profile: PROFILE })) as string;
        const stateOf = () =>
          events.findLast((event) => event.type === "state" && event.state.handle === again);
        const draw = () =>
          host.executeJavaScript(
            `(() => { const w = document.createElement("webview"); w.setAttribute("partition", "matter-web:${again}"); w.src = "about:blank"; w.id = "again"; document.body.append(w); return 1; })()`,
          );
        await draw();
        await until(() => {
          const last = stateOf();
          return last?.type === "state" && last.state.crashed === "unreachable";
        }, "unreachable guest state");
        const failed = stateOf();
        await host.executeJavaScript(`document.getElementById("again").remove(); 1`);
        await draw();
        await until(() => {
          const last = stateOf();
          return last?.type === "state" && last.state.attached;
        }, "drawn again");
        return { failed: failed?.type === "state" ? failed.state : undefined, attached: true };
      },
      // A creation that waited on its profile's clearing, and was stopped meanwhile.
      async orphan() {
        const clearing = outcome(run({ op: "clear-profile", profile: PROFILE }));
        const stop = new AbortController();
        const made = outcome(run({ op: "create", profile: PROFILE }, identity, stop.signal));
        stop.abort();
        await clearing;
        const created = await made;
        const handles = new Set(
          events.flatMap((event) => (event.type === "state" ? [event.state.handle] : [])),
        );
        return { created, handles: handles.size };
      },
      // A popup window's dialogs: no quark can answer them, and none is Electron's box.
      async "popup-dialogs"() {
        await outcome(run({ op: "configure", handle, directives: { popups: "window" } }));
        await evaluate(`window.open(location.href, "p", "width=300,height=300"); 1`);
        await until(() => BrowserWindow.getAllWindows().length === 2, "a popup window");
        const popup = BrowserWindow.getAllWindows().find((each) => each !== window);
        await until(() => popup?.webContents.getURL() === env("PAGE_URL"), "the popup loaded");
        const answered = await deadline(
          popup?.webContents.executeJavaScript(`[confirm("From a popup?"), alert("Hello")]`) ??
            Promise.resolve(),
          "the popup's dialogs",
        );
        return { boxes, answered };
      },
      // An idle profile, none of whose pages is open, while its clearing runs and after it fails.
      async "idle-clear"() {
        const idle = { id: "0a1b2c3d-0000-4000-8000-0000000000aa", kind: "persistent" } as const;
        const ses = session.fromPartition(partitionOf(identity.installation, idle));
        const wipe = ses.clearStorageData.bind(ses);
        let release = () => {};
        ses.clearStorageData = () =>
          new Promise<void>((done) => {
            release = () => void wipe().then(done);
          });
        const clearing = outcome(run({ op: "clear-profile", profile: idle }));
        let made = false;
        const making = outcome(run({ op: "create", profile: idle })).then((result) => {
          made = true;
          return result;
        });
        // Long enough for a create that doesn't wait to have answered.
        await new Promise((done) => setImmediate(done));
        await new Promise((done) => setImmediate(done));
        const duringClear = made;
        release();
        const cleared = await clearing;
        const afterClear = await making;
        // A clearing that fails keeps the profile shut until one works.
        const opened = (afterClear as { value?: string }).value;
        if (opened) await run({ op: "close", handle: opened });
        ses.clearStorageData = () => Promise.reject(new Error("The disk is full"));
        const failed = await outcome(run({ op: "clear-profile", profile: idle }));
        const whileFailed = await outcome(run({ op: "create", profile: idle }));
        ses.clearStorageData = wipe;
        const again = await outcome(run({ op: "clear-profile", profile: idle }));
        const afterAgain = await outcome(run({ op: "create", profile: idle }));
        return { duringClear, cleared, afterClear, failed, whileFailed, again, afterAgain };
      },
      // More pages asked for at once than a quark may have open.
      async cap() {
        const asked = WEB_LIMITS.surfaces + 6;
        const answers = await Promise.all(
          Array.from({ length: asked }, () => outcome(run({ op: "create", profile: PROFILE }))),
        );
        const made = answers.filter((answer) => "value" in answer).length;
        const refused = answers.filter((answer) => "code" in answer).map((answer) => answer.code);
        // The scenario's own page was open already.
        return { open: made + 1, limit: WEB_LIMITS.surfaces, refused: [...new Set(refused)] };
      },
      // A recording of the page: shown on the page while it runs, its file
      // the quark's once stopped, and gone with its page if never stopped.
      async recording() {
        const shows = () =>
          window.webContents.executeJavaScript(
            `[...document.querySelectorAll(".matter-web-page-recording")].filter((each) => !each.hidden).map((each) => each.textContent)`,
          );
        const record = (expectedRevision = revision()) =>
          outcome(run({ op: "record", handle, expectedRevision, ms: 10_000 }));
        const stale = await record("stale");
        const started = (await record()) as { value?: { id: string } };
        const id = started.value?.id ?? "";
        await until(() => state()?.recording?.id === id, "its state says it records");
        await painted(window.webContents);
        const shown = await shows();
        const busy = await record();
        for (let frame = 0; frame < 20; frame++) await painted(guest());
        const stopped = (await outcome(run({ op: "stop-recording", id }))) as {
          value?: { path: string; bytes: number; mimeType: string };
        };
        const file = stopped.value?.path ?? "";
        const head = existsSync(file) ? readFileSync(file).subarray(0, 4).toString("hex") : "";
        await until(
          () => events.some((event) => event.type === "recording-ended" && event.id === id),
          "heard it end",
        );
        const endedHow = events.findLast((event) => event.type === "recording-ended");
        await painted(window.webContents);
        const shownAfter = await shows();
        // Another, which reaches its limit and waits, whole, for a stop that
        // never comes: its page closing takes its file.
        const next = (await outcome(
          run({ op: "record", handle, expectedRevision: revision(), ms: 1_000 }),
        )) as { value?: { id: string } };
        const nextId = next.value?.id ?? "";
        await until(
          () =>
            events.some(
              (event) =>
                event.type === "recording-ended" && event.id === nextId && event.reason === "limit",
            ),
          "it reached its limit",
        );
        const nextFile = resolve(
          env("HOME_DIR"),
          "quarks",
          identity.id,
          "web-recordings",
          `${nextId}.webm`,
        );
        const waited = existsSync(nextFile);
        // Its page closing ends its scope, file and all, before the quark hears it closed.
        await outcome(run({ op: "close", handle }));
        await until(
          () => events.some((event) => event.type === "closed" && event.handle === handle),
          "heard the page close",
        );
        return {
          stale,
          shown,
          busy,
          stopped: stopped.value && {
            bytes: stopped.value.bytes,
            mimeType: stopped.value.mimeType,
          },
          head,
          kept: existsSync(file),
          ended: endedHow?.type === "recording-ended" ? endedHow.reason : undefined,
          shownAfter,
          waited,
          nextFile: existsSync(nextFile),
        };
      },
      // The page's inspector: the person opens it, an agent can't, and it
      // closes with its page.
      async devtools() {
        const inspector = (open: boolean, person: boolean, expectedRevision = revision()) =>
          outcome(
            run(
              { op: "devtools", handle, expectedRevision, open },
              identity,
              new AbortController().signal,
              person,
            ),
          );
        const byAgent = await inspector(true, false);
        const stale = await inspector(true, true, "stale");
        const before = revision();
        const opened = nextEvent(guest(), "devtools-opened", "the inspector opened");
        const byPerson = await inspector(true, true);
        await opened;
        await until(
          () => events.some((event) => event.type === "devtools" && event.open),
          "heard it open",
        );
        const movedOn = revision() !== before;
        const again = await inspector(true, true);
        const closed = nextEvent(guest(), "devtools-closed", "the inspector closed");
        // Closing takes any revision.
        const byQuark = await inspector(false, false, "stale");
        await closed;
        await until(
          () => events.some((event) => event.type === "devtools" && !event.open),
          "heard it close",
        );
        // Opened again, it closes with its page.
        await inspector(true, true);
        await nextEvent(guest(), "devtools-opened", "opened again");
        const page = guest();
        await outcome(run({ op: "close", handle }));
        await until(() => page.isDestroyed(), "the page closed");
        return {
          byAgent,
          stale,
          byPerson,
          again,
          byQuark,
          movedOn,
          windows: BrowserWindow.getAllWindows().length,
        };
      },
      // A quark's process ending closes its pages and their popups: a request
      // after it finds none, and nothing of them is heard after.
      async released() {
        await outcome(run({ op: "configure", handle, directives: { popups: "window" } }));
        await evaluate(`window.open(location.href, "p", "width=300,height=300"); 1`);
        await until(() => BrowserWindow.getAllWindows().length === 2, "the popup opened");
        const guestBefore = guest();
        web.release(identity);
        await until(() => BrowserWindow.getAllWindows().length === 1, "the popup closed");
        await until(() => guestBefore.isDestroyed(), "the guest closed");
        const closed = events.findLast((event) => event.type === "closed");
        const heard = events.length;
        const after = await outcome(
          run({
            op: "dispatch",
            handle,
            dispatch: { expectedRevision: "0", command: { kind: "reload" } },
          }),
        );
        return {
          closed: closed?.type === "closed" ? closed.reason : undefined,
          after,
          heardAfter: events.length - heard,
          windows: BrowserWindow.getAllWindows().length,
        };
      },
      // A hidden draw stopped while it loads destroys its window; a page
      // Matter's page shows is served until the page loads again.
      async pages() {
        const theme = {} as PageTheme;
        const look = { font: "instrument-sans", shape: "rounded" } as const;
        const before = BrowserWindow.getAllWindows().length;
        const made = new Promise<void>((done) => app.once("browser-window-created", () => done()));
        const drawing = runtime.runFork(
          desk.drawPage({ html: "<p>slow</p><script>for(;;){}</script>", seen: true, theme, look }),
        );
        await deadline(made, "the hidden window");
        const during = BrowserWindow.getAllWindows().length;
        await runtime.runPromise(Fiber.interrupt(drawing));
        const after = BrowserWindow.getAllWindows().length;
        const url = await runtime.runPromise(asWindow("<p>shown</p>", theme, look));
        // A page no longer served is refused before it loads.
        const served = () =>
          session
            .fromPartition(PAGES_PARTITION)
            .fetch(url)
            .then(
              (response) => response.status,
              () => "refused",
            );
        const shown = await served();
        const reloaded = nextEvent(
          window.webContents,
          "did-navigate",
          "Matter's page loaded again",
        );
        window.webContents.reload();
        await reloaded;
        return { before, during, after, shown, gone: await served() };
      },
      // A page a check draws and the same page Matter's page shows carry one
      // base sheet, in the person's type and corners.
      async pageType() {
        const theme = { "--matter-window": "#111111" } as PageTheme;
        const chosen = { font: "geist-mono", shape: "square" } as const;
        const html = "<p>slow</p><script>for(;;){}</script>";
        // The hidden window's page, heard from the moment the window is made.
        const loading = new Promise<string>((done) =>
          app.once("browser-window-created", (_event, created) =>
            created.webContents.once("did-start-navigation", ({ url }) => done(url)),
          ),
        );
        const drawing = runtime.runFork(desk.drawPage({ html, seen: true, theme, look: chosen }));
        const hidden = await deadline(loading, "the hidden page");
        const pages = session.fromPartition(PAGES_PARTITION);
        const document = (url: string) => pages.fetch(url).then((response) => response.text());
        const checked = await document(hidden);
        await runtime.runPromise(Fiber.interrupt(drawing));
        const shown = await document(await runtime.runPromise(asWindow(html, theme, chosen)));
        // The sheet after the theme's own rule, whose ground differs.
        const sheet = (served: string) => /<style>:root \{[^}]*\} (.*)<\/style>/s.exec(served)?.[1];
        return { checked: sheet(checked), shown: sheet(shown) };
      },
      // A download, staged where its quark places it.
      async download() {
        await evaluate(
          `(() => { const a = document.createElement("a"); a.href = "/file"; a.download = "report.txt"; document.body.append(a); a.click(); return 1; })()`,
        );
        await until(
          () =>
            events.some(
              (event) => event.type === "download" && event.download.state === "completed",
            ),
          "downloaded",
        );
        const done = events.findLast((event) => event.type === "download");
        const path = done?.type === "download" ? done.download.path : undefined;
        return {
          download: done?.type === "download" ? done.download : undefined,
          staged: !!path && path.startsWith(env("HOME_DIR")) && existsSync(path),
          content: path ? readFileSync(path, "utf8") : undefined,
        };
      },
    };
    const chosen = scenarios[env("SCENARIO")];
    if (!chosen) throw new Error(`No scenario ${env("SCENARIO")}`);
    const result = await chosen();
    process.stdout.write(`${JSON.stringify(result)}\n`, () => app.exit(0));
  })
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
    app.exit(1);
  });
