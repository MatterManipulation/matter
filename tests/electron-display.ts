// Each Electron test file draws on an X display of its own. One display has
// one keyboard focus, so files that shared the suite's display took each
// other's focus (a focus check red in the suite and green alone). Where
// there is no display to draw on, the files skip as before.

import { afterAll } from "vitest";
import { startXvfb } from "../scripts/xvfb.ts";

if (process.platform === "linux" && process.env.DISPLAY) {
  const { group, display } = startXvfb("1280x1024");
  afterAll(() => group.kill());
  process.env.DISPLAY = await display;
}
