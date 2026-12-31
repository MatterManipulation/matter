import { BrowserWindow } from "electron";
import { drawn } from "../electron-main.ts";

/** One size of Matter: its window, the windows open in it, and what it says there. */
interface Look {
  name: string;
  size: [width: number, height: number];
  touch?: boolean;
  query?: string;
  scenes: string[];
}
const ASKS = ["command", "long", "endless", "fields", "secret", "theme"];
const NEWS = ["news", "finished", "installing", "failed", "failedTwo", "toast"];
const LOOKS: Look[] = [
  { name: "wide", size: [1280, 860], scenes: [...ASKS, ...NEWS] },
  {
    name: "two",
    size: [1280, 860],
    query: "windows=conversation,marketplace",
    scenes: ["command"],
  },
  { name: "phone", size: [360, 760], touch: true, scenes: [...ASKS, ...NEWS] },
  // As narrow, with a mouse.
  { name: "narrow", size: [360, 760], scenes: [...ASKS, ...NEWS] },
  // A phone with its keyboard up.
  { name: "short", size: [360, 380], touch: true, scenes: ["command", "long", "secret"] },
  // A phone on its side.
  { name: "side", size: [800, 360], touch: true, scenes: ["command"] },
];

void drawn({ width: 200, height: 200 }, async (_window, file) => {
  const measured: Record<string, unknown> = {};
  for (const { name, size, touch, query, scenes } of LOOKS) {
    const window = new BrowserWindow({
      show: true,
      frame: false,
      width: size[0],
      height: size[1],
      useContentSize: true,
      webPreferences: { backgroundThrottling: false },
    });
    const web = window.webContents;
    await window.loadFile(file, query ? { search: query } : {});
    if (touch) {
      web.debugger.attach("1.3");
      await web.debugger.sendCommand("Emulation.setTouchEmulationEnabled", {
        enabled: true,
        maxTouchPoints: 5,
      });
    }
    await web.executeJavaScript("small.settle()");
    const seen: Record<string, unknown> = {};
    for (const scene of scenes) {
      seen[scene] = await web.executeJavaScript(`small.say("${scene}")`);
      await web.executeJavaScript('small.say("clear")');
    }
    if (scenes.includes("toast")) {
      seen.more = await web.executeJavaScript(
        'small.say("command").then(() => small.press("More choices"))',
      );
      seen.why = await web.executeJavaScript('small.press("Decline and say why…")');
      await web.executeJavaScript('small.say("clear")');
      seen.over = await web.executeJavaScript(
        'small.say("endless").then(() => small.say("toast"))',
      );
      await web.executeJavaScript('small.say("clear")');
    }
    measured[name] = {
      home: await web.executeJavaScript("small.now()"),
      ...seen,
    };
    if (name === "wide") {
      measured.warp = await web.executeJavaScript("small.warp()");
      measured.answered = await web.executeJavaScript('small.leaves("Allow")');
      measured.moved = await web.executeJavaScript("small.moved()");
      // Last: what is put away stays so.
      measured.putAway = await web.executeJavaScript('small.leaves("Put away")');
    }
    if (name === "phone") {
      measured.underMark = await web.executeJavaScript('small.covered("mark")');
      measured.underPage = await web.executeJavaScript('small.covered("page")');
      measured.underOwn = await web.executeJavaScript('small.covered("card")');
      await web.executeJavaScript('small.say("secret")');
      measured.typedUpright = await web.executeJavaScript("small.typing()");
      await web.executeJavaScript('small.say("clear")');
      measured.atWork = await web.executeJavaScript("small.atWork()");
      measured.putAwayOnPhone = await web.executeJavaScript('small.leaves("Put away")');
    }
    if (name === "side") {
      for (const scene of ["secret", "fields"]) {
        await web.executeJavaScript(`small.say("${scene}")`);
        await web.executeJavaScript("small.typing()");
        // Its keyboard comes up, which takes of the page's height; the system's bar has its own.
        await web.executeJavaScript(
          'document.documentElement.style.setProperty("--matter-inset-top", "26px")',
        );
        window.setContentSize(size[0], 152);
        await web.executeJavaScript("small.settle()");
        measured[`${scene}Typed`] = await web.executeJavaScript("small.typing()");
        await web.executeJavaScript('small.say("clear")');
        window.setContentSize(...size);
        await web.executeJavaScript("small.settle()");
      }
    }
    window.destroy();
  }
  await new Promise<void>((done) =>
    process.stdout.write(`BAR ${JSON.stringify(measured)}\n`, () => done()),
  );
});
