import * as Effect from "effect/Effect";
import type { BrowserWindow, SaveDialogOptions, SaveDialogReturnValue } from "electron";
import { beforeEach, expect, test, vi } from "vitest";
import { MainWindow } from "../src/shell/main-window.ts";

const dialogs = vi.hoisted(() => ({
  saveCalls: [] as SaveDialogOptions[],
  saveResult: { canceled: false, filePath: "/tmp/out.txt" } as SaveDialogReturnValue,
}));

vi.mock("electron", () => ({
  app: {},
  BrowserWindow: class {},
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async (_window: unknown, options: SaveDialogOptions) => {
      dialogs.saveCalls.push(options);
      return dialogs.saveResult;
    },
  },
  Notification: class {},
  nativeTheme: { shouldUseDarkColors: false },
  session: {},
  shell: {},
  systemPreferences: {},
}));

const { chooserDesk } = await import("../src/shell/electron-desks.ts");

const fakeWindow = {
  current: () => ({}) as BrowserWindow,
} as unknown as MainWindow["Service"];

beforeEach(() => {
  dialogs.saveCalls.length = 0;
  dialogs.saveResult = { canceled: false, filePath: "/tmp/out.txt" };
});

test("saveAs asks Electron's save dialog to confirm before overwriting on Linux", async () => {
  const chosen = await Effect.runPromise(
    chooserDesk.pipe(
      Effect.flatMap((desk) =>
        desk.saveAs({ title: "Save deck", suggestedName: "deck.pptx", extensions: ["pptx"] }),
      ),
      Effect.provideService(MainWindow, fakeWindow),
    ),
  );
  expect(chosen).toBe("/tmp/out.txt");
  expect(dialogs.saveCalls).toEqual([
    {
      title: "Save deck",
      defaultPath: "deck.pptx",
      filters: [{ name: "Save deck", extensions: ["pptx"] }],
      properties: ["showOverwriteConfirmation"],
    },
  ]);
});

test("saveAs with no options still sets showOverwriteConfirmation and returns undefined when cancelled", async () => {
  dialogs.saveResult = { canceled: true, filePath: "" };
  const chosen = await Effect.runPromise(
    chooserDesk.pipe(
      Effect.flatMap((desk) => desk.saveAs({})),
      Effect.provideService(MainWindow, fakeWindow),
    ),
  );
  expect(chosen).toBeUndefined();
  expect(dialogs.saveCalls).toEqual([{ properties: ["showOverwriteConfirmation"] }]);
});
