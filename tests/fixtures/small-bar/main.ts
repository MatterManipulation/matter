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
const LINES = ["news", "finished", "installing", "failed", "failedTwo"];
const NEWS = [...LINES, "toast"];
const HOME = "windows=&tiles=";
const LOOKS: Look[] = [
  { name: "wide", size: [1280, 860], scenes: [...ASKS, ...NEWS] },
  {
    name: "two",
    size: [1280, 860],
    query: "windows=conversation,marketplace",
    scenes: ["command"],
  },
  { name: "phone", size: [360, 760], touch: true, scenes: [...ASKS, "turnOn", "wide", ...NEWS] },
  // As narrow, with a mouse.
  { name: "narrow", size: [360, 760], scenes: [...ASKS, ...NEWS] },
  // A phone with its keyboard up.
  { name: "short", size: [360, 380], touch: true, scenes: ["command", "long", "secret"] },
  // A phone on its side.
  { name: "side", size: [800, 360], touch: true, scenes: ["command"] },
  { name: "island", size: [402, 874], touch: true, scenes: [] },
  // An S23 on its side, its keyboard up.
  { name: "beside", size: [780, 191], touch: true, scenes: [] },
  // Home on a phone, and on its side.
  { name: "atHome", size: [360, 760], touch: true, query: HOME, scenes: ["turnOn"] },
  { name: "homeSide", size: [780, 360], touch: true, query: HOME, scenes: [] },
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
    // The phone's card has neither "…" nor a reason: they are in the conversation.
    if (scenes.includes("toast") && !touch) {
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
      await web.executeJavaScript('small.say("secret")');
      measured.typedUpright = await web.executeJavaScript("small.typing()");
      await web.executeJavaScript('small.say("clear")');
      measured.atWork = await web.executeJavaScript("small.atWork()");
      // Turned on its side while typed in, with the inset it settles at said after the page's size.
      await web.executeJavaScript('small.say("secret")');
      await web.executeJavaScript("small.typing()");
      window.setContentSize(800, 191);
      await web.executeJavaScript("small.settle()");
      await web.executeJavaScript(
        'document.documentElement.style.setProperty("--matter-inset-top", "26px")',
      );
      await web.executeJavaScript("small.settle()");
      measured.turned = await web.executeJavaScript("small.typedNow()");
      await web.executeJavaScript('small.say("clear")');
      window.setContentSize(...size);
      await web.executeJavaScript("small.settle()");
      // An answer, or a swipe down, then taps where the finger was, and one elsewhere, as a phone sends them.
      const send = (type: string, x?: number, y?: number) =>
        web.debugger.sendCommand("Input.dispatchTouchEvent", {
          type,
          touchPoints: x === undefined ? [] : [{ x, y }],
        });
      const tap = async (x: number, y: number) => {
        await send("touchStart", x, y);
        await send("touchEnd");
      };
      const seconds: unknown[] = [];
      for (const [scene, by] of [
        ["command", '[aria-label="Allow"]'],
        ["command", '[aria-label="Decline"]'],
        ["pick", ".hand-card-choice"],
        ["own", '[aria-label="Remove"]'],
        ["own", '[aria-label="Cancel"]'],
        ["long", ".hand-card-grip"],
        // It goes by itself, as the page draws its ask or another device answered it.
        ["command", "itself"],
        ["endless", "Put away"],
      ] as const) {
        const itself = by === "itself";
        const part = itself ? '[aria-label="Allow"]' : by === "Put away" ? ".hand-card-grip" : by;
        const { x, y } = await web.executeJavaScript(`small.standsOver("${scene}", '${part}')`);
        const started = Date.now();
        const at = (ms: number) =>
          new Promise((done) => setTimeout(done, started + ms - Date.now()));
        const swiped = by === ".hand-card-grip";
        if (swiped) {
          await send("touchStart", x, y);
          for (const down of [20, 50, 90, 130]) await send("touchMove", x, y + down);
          await send("touchEnd");
        } else if (itself) await web.executeJavaScript('small.say("clear")');
        else await tap(x, y);
        await at(300);
        const place = swiped ? y + 60 : y;
        await tap(x, place);
        await tap(x, 200);
        await at(900);
        await tap(x, place);
        await at(1000);
        seconds.push({ scene, by, ...(await web.executeJavaScript("small.taken()")) });
      }
      measured.seconds = seconds;
      // News comes where an answer was: a second tap at once, and a press once it could be read.
      const { came, x, y } = await web.executeJavaScript("small.newsComes()");
      const until = (ms: number) => new Promise((done) => setTimeout(done, came + ms - Date.now()));
      await until(400);
      await tap(x, y);
      await until(700);
      const early = await web.executeJavaScript("small.newsNow()");
      await until(1_000);
      await tap(x, y);
      await until(1_300);
      measured.newsTaps = { early, late: await web.executeJavaScript("small.newsNow()") };
      await web.executeJavaScript("small.newsOver()");
      // Last: what is put away stays so.
      measured.sunk = await web.executeJavaScript('small.sinks("command", ".hand-card-grip")');
    }
    if (query === HOME) {
      const lines: Record<string, unknown> = {};
      for (const scene of LINES)
        lines[scene] = await web.executeJavaScript(`small.overHome("${scene}")`);
      measured[`${name}Lines`] = lines;
    }
    if (name === "beside") {
      const beside: unknown[] = [];
      for (const [scene, top] of [
        ["long", 0],
        ["long", 26],
        ["pick", 26],
      ] as const) {
        const tight = await web.executeJavaScript(`small.askedBeside("${scene}", ${top})`);
        // The keyboard goes.
        window.setContentSize(size[0], 360);
        await web.executeJavaScript("small.settle()");
        const whole = await web.executeJavaScript("small.besideNow()");
        beside.push({ scene, tight, whole });
        await web.executeJavaScript(
          'document.querySelector("body > .conversation-dock").remove(); small.say("clear")',
        );
        window.setContentSize(...size);
        await web.executeJavaScript("small.settle()");
      }
      measured.beside = beside;
      // An S20's page there is shorter still.
      window.setContentSize(800, 162);
      await web.executeJavaScript("small.settle()");
      measured.least = await web.executeJavaScript('small.askedBeside("long", 24, 93)');
    }
    if (name === "island") measured.overBox = await web.executeJavaScript("small.overBox()");
    if (name === "atHome")
      measured.homeSunk = await web.executeJavaScript(
        'small.sinks("failed", ".hand-card-face > .matter-sr-only")',
      );
    if (name === "side") {
      measured.typed = [];
      // What the keyboard leaves of the page: 162 on an S20, 191 on an S23, about 160 on an iPhone.
      for (const scene of ["secret", "fields"])
        for (const height of [150, 162, 191, 220]) {
          await web.executeJavaScript(`small.say("${scene}")`);
          await web.executeJavaScript("small.typing()");
          // The system's bar has its own.
          await web.executeJavaScript(
            'document.documentElement.style.setProperty("--matter-inset-top", "26px")',
          );
          window.setContentSize(size[0], height);
          await web.executeJavaScript("small.settle()");
          (measured.typed as unknown[]).push({
            scene,
            ...(await web.executeJavaScript("small.typedNow()")),
          });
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
