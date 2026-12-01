// A stand-in for an engine: it starts a worker in a session of its
// own, as an engine's tool may, and prints the worker's ID. The
// worker starts a detached process of its own on SIGUSR2, as a tool's dev
// server would be. It prints its own ID once ready, then each server's ID,
// and also writes that ID to DETACHING_ENGINE_OUT when supplied.
import { spawn } from "node:child_process";

const WORKER = `
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
process.on("SIGUSR2", () => {
  const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1 << 30)"], {
    detached: true,
    stdio: "ignore",
  });
  if (process.argv[1]) writeFileSync(process.argv[1], String(server.pid));
  process.stdout.write(String(server.pid) + "\\n");
});
process.stdout.write(String(process.pid) + "\\n");
setInterval(() => {}, 1 << 30);
`;

spawn(process.execPath, ["-e", WORKER, process.env.DETACHING_ENGINE_OUT ?? ""], {
  detached: true,
  stdio: ["ignore", "inherit", "ignore"],
});
setInterval(() => {}, 1 << 30);
