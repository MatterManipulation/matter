import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { expect, onTestFinished, test } from "vitest";

/** jsdom ships no types of its own, and the test needs fromURL alone. */
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: { fromURL(url: string): Promise<{ window: { document: Document; close(): void } }> };
};

test("the kit's jsdom loads a page from a server, as a quark's test may", async () => {
  // jsdom fetches through the Undici it requires: one an override forces to an
  // older major takes the request and never answers.
  const server = createServer((_request, response) =>
    response.end("<!doctype html><title>Served</title>"),
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => void server.close());
  const { port } = server.address() as AddressInfo;
  const dom = await JSDOM.fromURL(`http://127.0.0.1:${port}/`);
  expect(dom.window.document.title).toBe("Served");
  dom.window.close();
});
