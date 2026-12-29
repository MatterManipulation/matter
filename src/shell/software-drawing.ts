import type { App, BrowserWindow, WebContents } from "electron";
import { failureAccount } from "../sdk/errors.ts";

/**
 * Marks Matter's page while Chromium draws without a GPU, having none it can
 * use or having lost it to crashes (`data-software`, glass.css). Listens from
 * the call: until the first `gpu-info-update`, Chromium says "software" on
 * every computer.
 */
export function softwareDrawing(app: App, log: (why: string) => void) {
  let software = false;
  let page: WebContents | undefined;
  const mark = () => {
    if (!page || page.isDestroyed()) return;
    page.mainFrame
      .executeJavaScript(`document.documentElement.toggleAttribute("data-software", ${software})`)
      .catch((error) => log(`Matter's page wasn't told how it is drawn: ${failureAccount(error)}`));
  };
  app.on("gpu-info-update", () => {
    const now = app.getGPUFeatureStatus().gpu_compositing.endsWith("_software");
    if (now === software) return;
    software = now;
    mark();
  });
  return (window: BrowserWindow): void => {
    page = window.webContents;
    page.on("dom-ready", mark);
  };
}
