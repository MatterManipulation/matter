// An IPv6 address written in a link is dialled as the address it is: its
// brackets are the URL's, never part of the host Node connects to or the
// name TLS checks.
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { brotliCompressSync } from "node:zlib";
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

test("forwarded with compress negotiates br/gzip on whole GETs and decodes back to plain bytes, leaving default forwards, HEAD, and Range uncompressed", async () => {
  const payload = "export const hello = 'world';\n".repeat(200);
  const compressed = brotliCompressSync(Buffer.from(payload));
  const seen: { method?: string; acceptEncoding?: string; range?: string }[] = [];
  const server = createHttpServer((req, res) => {
    seen.push({
      method: req.method,
      acceptEncoding: req.headers["accept-encoding"],
      range: req.headers.range,
    });
    if (
      req.method === "GET" &&
      !req.headers.range &&
      req.headers["accept-encoding"]?.includes("br")
    ) {
      res.writeHead(200, {
        "content-type": "text/javascript; charset=utf-8",
        "content-encoding": "br",
        "content-length": String(compressed.byteLength),
      });
      res.end(compressed);
      return;
    }
    res.writeHead(200, {
      "content-type": "text/javascript; charset=utf-8",
      "content-length": String(Buffer.byteLength(payload)),
    });
    res.end(req.method === "HEAD" ? undefined : payload);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  onTestFinished(() => new Promise<void>((done) => server.close(() => done())));
  const { port } = server.address() as { port: number };
  const target = { url: new URL(`http://127.0.0.1:${port}/quarks/code/ui.mjs`), headers: {} };

  // 1) Cross-computer whole GET with compress: asks br/gzip over the wire, returns decoded plain text.
  const compressedRes = await forwarded(
    new Request("http://127.0.0.1/quarks/code/ui.mjs"),
    target,
    {
      compress: true,
    },
  );
  expect(compressedRes.status).toBe(200);
  expect(compressedRes.headers.get("content-encoding")).toBeNull();
  expect(await compressedRes.text()).toBe(payload);

  // 2) Default forward (app:// loopback): never passes Accept-Encoding.
  const plainRes = await forwarded(
    new Request("http://127.0.0.1/quarks/code/ui.mjs", { headers: { "accept-encoding": "br" } }),
    target,
  );
  expect(plainRes.status).toBe(200);
  expect(await plainRes.text()).toBe(payload);

  // 3) HEAD and Range with compress: never ask for compression (keeps exact byte sizes and ranges).
  const headRes = await forwarded(
    new Request("http://127.0.0.1/quarks/code/ui.mjs", { method: "HEAD" }),
    target,
    { compress: true },
  );
  expect(headRes.headers.get("content-length")).toBe(String(Buffer.byteLength(payload)));
  await forwarded(
    new Request("http://127.0.0.1/quarks/code/ui.mjs", { headers: { range: "bytes=0-15" } }),
    target,
    { compress: true },
  );

  expect(seen).toEqual([
    { method: "GET", acceptEncoding: "br, gzip", range: undefined },
    { method: "GET", acceptEncoding: undefined, range: undefined },
    { method: "HEAD", acceptEncoding: undefined, range: undefined },
    { method: "GET", acceptEncoding: undefined, range: "bytes=0-15" },
  ]);
});
