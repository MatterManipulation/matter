// Holds a home's lock as a Matter does (an exclusive transaction on
// home.lock), in a process of its own, says "held", and lets go of it the
// number of milliseconds after a test sends it that number.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const lock = new DatabaseSync(join(process.argv[2], "home.lock"), { timeout: 0 });
lock.exec("PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE");
process.send("held");
process.on("message", (ms) =>
  setTimeout(() => {
    lock.close();
    process.disconnect();
  }, ms),
);
