// An IPv6 address written in a link is dialled as the address it is: its
// brackets are the URL's, never part of the host Node connects to or the
// name TLS checks.
import { createServer } from "node:net";
import { expect, test } from "vitest";
import { asked, dialOf, OutsideNetwork, upgraded } from "../src/contract/forwarded.ts";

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
