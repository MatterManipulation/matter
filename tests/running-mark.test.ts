import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { MATTER_APP_ID } from "../src/shell/app-id.ts";
import { runningMarkName } from "../src/shell/running-mark.ts";

test("Matter's running mark is the mutex its installer waits on", async () => {
  const script = await readFile(new URL("../scripts/installer.nsh", import.meta.url), "utf8");
  // electron-builder defines APP_ID from build.appId (tests/app-id.test.ts).
  // biome-ignore lint/suspicious/noTemplateCurlyInString: NSIS's define, as the script writes it
  const mark = runningMarkName("${APP_ID}");
  expect(script).toContain(`OpenMutexW(i 0x00100000, i 0, w "${mark}")`);
  expect(runningMarkName(MATTER_APP_ID)).toBe(`Local\\${MATTER_APP_ID}.main`);
});
