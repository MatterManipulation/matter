// A shell for a test: forks the server's program with its start values, as
// Matter's shell does, and passes on what it says with the server's PID.
// The server writes to this process's own stdout and stderr, which outlive
// it only while the server runs.
import { fork } from "node:child_process";

const [entry, values] = process.argv.slice(2);
const server = fork(entry, [values], {
  execArgv: [],
  stdio: ["ignore", "inherit", "inherit", "ipc"],
});
server.on("message", (message) => process.send({ ...message, pid: server.pid }));
