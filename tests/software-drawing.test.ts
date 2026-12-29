// @vitest-environment jsdom
import { EventEmitter } from "node:events";
import type { App, BrowserWindow } from "electron";
import { expect, test } from "vitest";
import { softwareDrawing } from "../src/shell/software-drawing.ts";

const root = document.documentElement;

test("the page is marked as drawn without a GPU only once Chromium knows, and again as that changes", () => {
  let compositing = "disabled_software";
  const app = Object.assign(new EventEmitter(), {
    getGPUFeatureStatus: () => ({ gpu_compositing: compositing }),
  });
  const page = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    mainFrame: { executeJavaScript: async (code: string) => new Function(code)() },
  });
  const knows = (now: string) => {
    compositing = now;
    app.emit("gpu-info-update");
  };
  const marked = () => root.hasAttribute("data-software");
  softwareDrawing(app as unknown as App, () => {})({
    webContents: page,
  } as unknown as BrowserWindow);
  // Before its GPU process reports, Chromium says "software" on every computer.
  page.emit("dom-ready");
  expect(marked()).toBe(false);
  knows("enabled");
  expect(marked()).toBe(false);
  // The GPU given up after crashes, with the page open.
  knows("disabled_software");
  expect(marked()).toBe(true);
  // A reload's new document has no mark until it is told.
  root.removeAttribute("data-software");
  page.emit("dom-ready");
  expect(marked()).toBe(true);
  knows("enabled");
  expect(marked()).toBe(false);
});
