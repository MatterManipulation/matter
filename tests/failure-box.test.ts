import { beforeEach, expect, test, vi } from "vitest";

/** Electron's box, the system's browser and quit, as each test lets the box end. */
const electron = vi.hoisted(() => ({
  shown: undefined as unknown as () => Promise<unknown>,
  opened: undefined as unknown as () => Promise<void>,
  did: [] as string[],
}));
vi.mock("electron", () => ({
  dialog: {
    showMessageBox: (options: { title: string; buttons: string[] }) => {
      electron.did.push(`box ${options.title}: ${options.buttons.join(", ")}`);
      return electron.shown();
    },
  },
  shell: {
    openExternal: (url: string) => {
      electron.did.push(`open ${url}`);
      return electron.opened();
    },
  },
  app: { quit: () => electron.did.push("quit") },
}));

const { refusedThenQuit } = await import("../src/shell/failure-box.ts");
const { HomeFormatMismatch, homeNotMade } = await import("../src/home/home-format.ts");

/** A home newer than this Matter, which a newer Matter opens. */
const NEWER = new HomeFormatMismatch({
  home: "/home/someone/.matter",
  newer: true,
  format: 9,
  min: 7,
  max: 7,
  report: "home.json says format 9",
});
const BOX = "box Matter couldn't start: Get Matter, Quit";
const PAGE = "open https://mattermanipulation.com/#get?home=9&opens=7-7";
const refuse = (problem: Parameters<typeof refusedThenQuit>[1] = NEWER) =>
  refusedThenQuit("Matter couldn't start", problem, (line) => electron.did.push(line));

beforeEach(() => {
  electron.did.length = 0;
  electron.opened = () => Promise.resolve();
});

test("a refusal's Get Matter opens the download page, then Matter quits", async () => {
  electron.shown = () => Promise.resolve({ response: 0 });
  await refuse();
  expect(electron.did).toEqual([BOX, PAGE, "quit"]);
});

test("a refusal no newer Matter helps offers Quit alone", async () => {
  electron.shown = () => Promise.resolve({ response: 0 });
  await refuse(homeNotMade("/home/someone/.matter", new Error("EIO")));
  expect(electron.did).toEqual(["box Matter couldn't start: Quit", "quit"]);
});

test("a refusal's Quit, or its box closed, quits Matter and opens nothing", async () => {
  electron.shown = () => Promise.resolve({ response: 1 });
  await refuse();
  expect(electron.did).toEqual([BOX, "quit"]);
});

test("a refusal's box that couldn't show, or a page that couldn't open, is logged, and Matter quits all the same", async () => {
  electron.shown = () => Promise.reject(new Error("no display"));
  await refuse();
  expect(electron.did).toEqual([
    BOX,
    `The box saying "Matter couldn't start" couldn't show, or its page open: no display`,
    "quit",
  ]);
  electron.did.length = 0;
  electron.shown = () => Promise.resolve({ response: 0 });
  electron.opened = () => Promise.reject(new Error("no browser"));
  await refuse();
  expect(electron.did).toEqual([
    BOX,
    PAGE,
    `The box saying "Matter couldn't start" couldn't show, or its page open: no browser`,
    "quit",
  ]);
});
