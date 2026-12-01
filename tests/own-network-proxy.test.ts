// No proxy stands between Matter and another computer: a proxy would
// resolve the computer's name itself, past the rule of the person's own
// network. Run where the environment asks Node to use one.
import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, onTestFinished, test } from "vitest";

/** A server on loopback that answers every request with `said`. */
const answering = (said: string) =>
  new Promise<Server>((ready) => {
    const server = createServer((_request, response) => response.end(said));
    server.listen(0, "127.0.0.1", () => ready(server));
    onTestFinished(() => new Promise<void>((closed) => server.close(() => closed())));
  });
const portOf = (server: Server) => (server.address() as { port: number }).port;

test("a request to another computer goes to it, never through a proxy the environment names", async () => {
  const computer = await answering("the computer");
  const proxy = await answering("a proxy");
  const forwarded = pathToFileURL(
    join(import.meta.dirname, "..", "src", "contract", "forwarded.ts"),
  ).href;
  const script = `
    const { asked } = await import(${JSON.stringify(forwarded)});
    const url = new URL("http://127.0.0.1:${portOf(computer)}/x");
    asked({ url, headers: {} }, "GET", {}, (response) => {
      let body = "";
      response.on("data", (part) => (body += part));
      response.on("end", () => console.log(body));
    }).end();`;
  const said = await new Promise<string>((done, failed) =>
    execFile(
      process.execPath,
      ["--experimental-transform-types", "--no-warnings", "--input-type=module", "-e", script],
      {
        env: {
          ...process.env,
          NODE_USE_ENV_PROXY: "1",
          HTTP_PROXY: `http://127.0.0.1:${portOf(proxy)}`,
          HTTPS_PROXY: `http://127.0.0.1:${portOf(proxy)}`,
          NO_PROXY: "",
        },
      },
      (error, stdout) => (error ? failed(error) : done(stdout.trim())),
    ),
  );
  expect(said).toBe("the computer");
});
