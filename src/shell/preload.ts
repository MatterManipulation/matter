import { contextBridge, ipcRenderer, webUtils } from "electron";
import { APP_SERVED, type AppStart, TICKET_CHANNEL, type Ticketed } from "../contract/start.ts";

// Asked once, as the page loads: what main will answer is handed over as one
// promise, so nothing in the page, a quark's window included, can ask for a
// second ticket. Main answers none to anything but Matter's own page, and
// the page reads an ask that failed as none too: main logs why.
const start: Promise<AppStart | null> = ipcRenderer.invoke(TICKET_CHANNEL).then(
  (ticketed: Ticketed | null) =>
    ticketed && {
      ...ticketed,
      kind: "app" as const,
      preload: __MATTER_BUILD__,
      platform: process.platform,
      pathOf: (file: File) => webUtils.getPathForFile(file) || null,
      served: APP_SERVED,
    },
  () => null,
);
contextBridge.exposeInMainWorld("matterStart", start);
