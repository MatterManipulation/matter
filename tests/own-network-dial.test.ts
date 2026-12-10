// An IPv6 address written in a link is dialled as the address it is: its
// brackets are the URL's, never part of the host Node connects to or the
// name TLS checks.
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import { expect, onTestFinished, test } from "vitest";
import { asked, dialOf, forwarded, OutsideNetwork, upgraded } from "../src/contract/forwarded.ts";

/** A loopback port no one listens on now: one listened on and closed. */
const closedPort = () =>
  new Promise<number>((found) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => found(port));
    });
  });

test("an IPv6 address is connected to as the address, not looked up as a name", async () => {
  const port = await closedPort();
  const failed = await new Promise<NodeJS.ErrnoException>((done) => {
    const request = asked({ url: new URL(`http://[::1]:${port}/x`), headers: {} }, "GET", {}, () =>
      done(new Error("answered")),
    );
    request.on("error", done);
    request.end();
  });
  // Refused by the port, so it was dialled; a name lookup of "[::1]" fails as no address.
  expect(failed.code).toBe("ECONNREFUSED");
});

test("TLS is checked for the bare address, with no server name for an address", () => {
  const url = new URL("https://[fd7a:115c:a1e0::1]:4100/x");
  expect(dialOf({ url, headers: {} })).toEqual({ host: "fd7a:115c:a1e0::1" });
  expect(dialOf({ url, host: "[fd7a:115c:a1e0::1]:4100", headers: {} })).toEqual({
    host: "fd7a:115c:a1e0::1",
  });
  expect(dialOf({ url, host: "studio.example.ts.net:4100", headers: {} })).toEqual({
    host: "fd7a:115c:a1e0::1",
    servername: "studio.example.ts.net",
  });
  expect(dialOf({ url: new URL("http://[::1]:4100/x"), host: "[::1]:4100", headers: {} })).toEqual({
    host: "::1",
  });
});

test("a carrier's WebSocket keeps the same rule: outside by its text, never dialled; loopback, as the address", async () => {
  for (const outside of ["https://example.com/computer/loopback?port=5173", "http://8.8.8.8/x"])
    expect(() => upgraded({ url: new URL(outside), headers: {} }), outside).toThrow(OutsideNetwork);
  const port = await closedPort();
  const socket = upgraded({
    url: new URL(`http://[::1]:${port}/computer/loopback?port=1`),
    headers: {},
  });
  const failed = await new Promise<NodeJS.ErrnoException>((done) => socket.once("error", done));
  expect(failed.code).toBe("ECONNREFUSED");
});

test("forwarded passes Accept-Encoding and streams back the compressed body intact", async () => {
  const payload = "export const hello = 'world';\n".repeat(200);
  const compressed = brotliCompressSync(Buffer.from(payload));
  let seenAcceptEncoding: string | undefined;
  const server = createHttpServer((req, res) => {
    seenAcceptEncoding = req.headers["accept-encoding"];
    res.writeHead(200, {
      "content-type": "text/javascript; charset=utf-8",
      "content-encoding": "br",
      "content-length": String(compressed.byteLength),
    });
    res.end(compressed);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  onTestFinished(() => new Promise<void>((done) => server.close(() => done())));
  const { port } = server.address() as { port: number };
  const request = new Request("http://127.0.0.1/quarks/code/ui.mjs", {
    headers: { "accept-encoding": "br, gzip" },
  });
  const response = await forwarded(request, {
    url: new URL(`http://127.0.0.1:${port}/quarks/code/ui.mjs`),
    headers: {},
  });
  expect(seenAcceptEncoding).toBe("br, gzip");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-encoding")).toBe("br");
  const body = Buffer.from(await response.arrayBuffer());
  expect(body.byteLength).toBe(compressed.byteLength);
  expect(brotliDecompressSync(body).toString("utf8")).toBe(payload);
});
