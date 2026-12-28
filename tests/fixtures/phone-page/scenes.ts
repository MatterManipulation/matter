// A phone page's scenes, run by the main of the test that draws it.
import { BrowserWindow } from "electron";

/** What the page at `file` answers of its `scenes`, then of each size it `wants`,
 * drawn in a phone's window under a finger. */
export async function phoneScenes(file: string) {
  const window = new BrowserWindow({
    show: true,
    width: 360,
    height: 780,
    useContentSize: true,
    frame: false,
    webPreferences: { backgroundThrottling: false },
  });
  const web = window.webContents;
  try {
    await window.loadFile(file);
    web.debugger.attach("1.3");
    await web.debugger.sendCommand("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 5,
    });
    const scenes = await web.executeJavaScript("window.scenes()");
    const sized: unknown[] = [];
    for (;;) {
      const size = await web.executeJavaScript("window.wants?.shift()");
      if (!size) break;
      window.setContentSize(size[0], size[1]);
      sized.push(await web.executeJavaScript(`window.sized(...${JSON.stringify(size)})`));
    }
    return { ...scenes, sized };
  } finally {
    window.destroy();
  }
}
