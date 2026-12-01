import { writeSync } from "node:fs";
import { app } from "electron";
import { failureBox } from "../../../src/shell/failure-box.ts";
import { failedStart } from "../../../src/shell/server-child.ts";

// Matter's own failed start, its box and all, with nobody to answer the box.
// It says so first, in the same turn as the box: a close the test asks after
// that finds the box up or about to be.
void app.whenReady().then(() => {
  writeSync(1, "FAILING\n");
  failedStart(new Error("ERR_FAILED (-2) loading 'app://matter/index.html'"), {
    failed: () => {},
    log: () => {},
    tell: failureBox,
    quit: () => app.quit(),
    quitting: () => false,
  });
});
