import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";
import type { TabsRead } from "./page.tsx";

async function main() {
  const file = process.argv.at(-1) ?? "";
  app.setPath("userData", join(dirname(file), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({ width: 1280, height: 700, webPreferences: { sandbox: true } });
  const web = window.webContents;
  const run = <T>(script: string) => web.executeJavaScript(script) as Promise<T>;
  const read = () => run<TabsRead>("window.readTabs()");
  const move = (x: number, y: number) =>
    web.sendInputEvent({ type: "mouseMove", x: Math.round(x), y: Math.round(y) });
  const press = (x: number, y: number) => {
    move(x, y);
    for (const type of ["mouseDown", "mouseUp"] as const)
      web.sendInputEvent({
        type,
        x: Math.round(x),
        y: Math.round(y),
        button: "left",
        clickCount: 1,
      });
  };
  try {
    await window.loadFile(file);
    const scenes = [];
    for (const [width, computers, more] of [
      [1200, false, 0],
      [1200, true, 0],
      [590, false, 0],
      [590, true, 0],
      [466, true, 0],
      [590, true, 6],
    ] as const) {
      await run(`window.drawTabs(${width}, ${computers}, ${more})`);
      // Every window in front once, so each has said what its head holds.
      const count = (await read()).tabs.length;
      const fronts: (TabsRead & { before: TabsRead; pressed: number; clear: boolean })[] = [];
      for (let round = 0; round < 2; round++)
        for (let at = 0; at < count; at++) {
          // As the person scrolls the strip to a tab that is out of sight.
          await run(`window.scrollToTab(${at})`);
          const before = await read();
          const tab = before.tabs[at];
          if (!tab) throw new Error("No tab to press");
          press(tab.x, tab.y);
          const after = await read();
          if (round)
            fronts.push({
              ...after,
              before,
              pressed: at,
              clear: await run<boolean>("window.controlsClear()"),
            });
        }
      move(640, 400);
      scenes.push({ width, computers, more, fronts });
    }
    // Hover: a tab behind shows its close, and nothing of any tab moves.
    await run("window.drawTabs(1200, false, 0)");
    const rest = await read();
    const other = rest.tabs[1];
    if (other) move(other.x, other.y);
    const hovered = await read();
    move(640, 400);
    // A title that changes changes its own tab's width alone.
    const change = (changes: object) => run(`window.changeWindow(${JSON.stringify(changes)})`);
    await change({ place: "Terminal at the riverside" });
    const renamed = await read();
    // Recording starts in the window in front, ends, and is left for another tab.
    await run("window.drawTabs(590, false, 0)");
    const quiet = await read();
    await change({ recording: "quark:infrastructure" });
    const recorded = await read();
    const stop = await run<boolean>("window.stopPoint()");
    await change({ recording: null });
    const stopped = await read();
    await change({ recording: "quark:infrastructure" });
    const away = quiet.tabs[1];
    if (away) press(away.x, away.y);
    const left = await read();
    move(640, 400);
    // The last tab of a full strip is in front and recorded: its name and its
    // close are brought clear of the words over the strip's end; so is every
    // tab, by the focus.
    await run("window.drawTabs(590, false, 0)");
    const end = (await read()).tabs.length - 1;
    const last = (await read()).tabs[end];
    if (last) press(last.x, last.y);
    move(640, 400);
    const lastQuiet = await read();
    await change({ recording: "quark:pages" });
    const lastRecorded = await read();
    const lastClear = await run<boolean>(`window.tabClear(${end})`);
    // From the first tab on by the keyboard, two steps a tab: it, then its close.
    const focused = [];
    await run("window.focusTab(0)");
    for (let at = 0; at <= end; at++) {
      if (at > 0)
        for (let step = 0; step < 2; step++) {
          for (const type of ["keyDown", "keyUp"] as const)
            web.sendInputEvent({ type, keyCode: "Tab" });
          await read();
        }
      focused.push(await run<boolean>(`window.tabClear(${at})`));
    }
    const lastStop = await run<boolean>("window.stopPoint()");
    await change({ recording: null });
    const lastStopped = await read();
    // Back comes and goes as the person walks inside Pages.
    await run("window.drawTabs(590, false, 0)");
    await change({ back: false });
    const noBack = await read();
    await change({ back: true });
    const back = await read();
    // Projects' view holds no controls any more: no window needs their room but Pages'.
    await run("window.drawTabs(590, false, 0)");
    const full = await read();
    const pages = full.tabs[3];
    if (!pages) throw new Error("No Pages tab");
    await run("window.closeTab(3)");
    const without = await read();
    await change({ bare: true });
    const bare = await read();
    process.stdout.write(
      `TABS ${JSON.stringify({ scenes, rest, hovered, renamed, quiet, recorded, stop, stopped, left, lastQuiet, lastRecorded, lastClear, focused, lastStop, lastStopped, noBack, back, without, bare })}\n`,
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
