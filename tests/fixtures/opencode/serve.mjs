// Stands in for `opencode serve` in the OpenCode server's tests: it listens on
// a free loopback port behind a password it makes, says both as OpenCode 2.2.6
// does, sends `server.connected` and then a frame split across two writes on
// `/api/event`, and echoes every other request, with the names of its
// OPENCODE_ variables, its inline configuration and whether project
// configuration is off. FAKE_SERVE=exit ends it before it listens, with code 3.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

if (process.env.FAKE_SERVE === "exit") process.exit(3);
const password = randomBytes(16).toString("hex");
const expected = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
const server = createServer((request, response) => {
  if (request.headers.authorization !== expected) {
    response.writeHead(401, { "content-type": "application/json" });
    response.end(JSON.stringify({ _tag: "UnauthorizedError", message: "Unauthorized" }));
    return;
  }
  if (request.url === "/api/event") {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write('data: {"type":"server.connected","data":{}}\n\n');
    response.write('data: {"type":"session.idle",');
    setTimeout(() => response.write('"data":{"sessionID":"ses_a"}}\n\n'), 10);
    return;
  }
  let body = "";
  request.on("data", (chunk) => {
    body += chunk;
  });
  request.on("end", () => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        method: request.method,
        url: request.url,
        body,
        args: process.argv.slice(2),
        env: Object.keys(process.env).filter((key) => key.startsWith("OPENCODE_")),
        config: process.env.OPENCODE_CONFIG_CONTENT,
        projectConfigOff: process.env.OPENCODE_CONFIG_PROJECT_DISABLE,
      }),
    );
  });
});
server.listen(0, "127.0.0.1", () => {
  console.log(`server listening on http://127.0.0.1:${server.address().port}`);
  console.log(`server password ${password}`);
});
