import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import { expect, onTestFinished, test } from "vitest";
import { APP_SERVED } from "../src/contract/start.ts";
import { StartSecret } from "../src/door/start-secret.ts";
import { fileUrl } from "../src/sdk/disk.ts";
import { appScheme } from "../src/shell/app-scheme.ts";
import { tempFolder } from "./temp-folder.ts";

const secret = Effect.runSync(
  Effect.gen(function* () {
    return yield* StartSecret;
  }).pipe(Effect.provide(StartSecret.layer)),
);

/** A server's listener standing in for Matter's routes: it hears each
 * request, and `answer` writes the reply, which may hold its body back. */
async function server(answer: (path: string, reply: ServerResponse) => void) {
  const heard: { path: string; headers: IncomingHttpHeaders }[] = [];
  const listener = createServer((request, reply) => {
    heard.push({ path: request.url ?? "", headers: request.headers });
    answer(request.url ?? "", reply);
  });
  await new Promise<void>((listening) => listener.listen(0, "127.0.0.1", listening));
  onTestFinished(
    () =>
      new Promise<void>((closed) => {
        listener.closeAllConnections();
        listener.close(() => closed());
      }),
  );
  return { port: (listener.address() as AddressInfo).port, heard };
}

/** The shell's handler over a page in a folder of its own, forwarding to
 * `port`, and the requests Electron would hand it, from `initiator`. */
async function handler(port: number) {
  const ui = await tempFolder("app-scheme");
  await mkdir(join(ui, "vendor"));
  await writeFile(
    join(ui, "index.html"),
    '<!doctype html><script type="importmap">{"imports":{}}</script>',
  );
  await writeFile(join(ui, "vendor", "react.js"), "export default 'react';");
  const scope = Effect.runSync(Scope.make());
  onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const serve = Effect.runSync(Scope.provide(appScheme(ui, { port, secret }), scope));
  const asked = (url: string, initiator?: string, headers: Record<string, string> = {}) =>
    serve(
      Object.assign(new Request(url, { headers }), initiator ? { initiatorOrigin: initiator } : {}),
    );
  return { asked };
}

test("the page's own files come from the disk, under the page's policy, with nothing forwarded", async () => {
  const { port, heard } = await server((_path, reply) => reply.end());
  const { asked } = await handler(port);

  const page = await asked("app://matter/index.html");
  expect(page.status).toBe(200);
  expect(page.headers.get("cache-control")).toBe("no-cache");
  expect(page.headers.get("content-security-policy")).toContain(
    "frame-src app://files app://mcp-apps",
  );
  const react = await asked("app://matter/vendor/react", "app://matter");
  expect([react.status, await react.text()]).toEqual([200, "export default 'react';"]);
  expect(react.headers.get("cache-control")).toBe("no-cache");
  expect((await asked("app://matter/missing.js", "app://matter")).status).toBe(404);
  expect(heard).toEqual([]);
});

test("anything else is forwarded with the start-up secret, and its answer streams back as it comes", async () => {
  let rest = () => {};
  const { port, heard } = await server((path, reply) => {
    if (!path.startsWith("/files/")) return reply.writeHead(304, { etag: '"r1"' }).end();
    reply.writeHead(206, {
      "content-type": "text/plain",
      "content-range": "bytes 2-7/10",
      "access-control-allow-origin": "app://matter",
    });
    reply.write("234");
    rest = () => reply.end("567");
  });
  const { asked } = await handler(port);

  const file = fileUrl(APP_SERVED.files, "/home/someone/notes.txt");
  const part = await asked(file, "app://matter", { range: "bytes=2-7", cookie: "no" });
  // Its head arrives before the server has sent all its body.
  expect(part.status).toBe(206);
  expect(Object.fromEntries(part.headers)).toEqual({
    "content-type": "text/plain",
    "content-range": "bytes 2-7/10",
    "access-control-allow-origin": "app://matter",
  });
  const reader = (part.body as ReadableStream<Uint8Array>).getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe("234");
  rest();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe("567");
  expect((await reader.read()).done).toBe(true);

  const [forwarded] = heard;
  expect(forwarded?.path).toBe(`/files${new URL(file).pathname}`);
  expect(forwarded?.headers.authorization).toBe(`Bearer ${Redacted.value(secret)}`);
  expect(forwarded?.headers.range).toBe("bytes=2-7");
  expect(forwarded?.headers.cookie).toBeUndefined();

  // A package's file, an attachment's copy and an app's document, each under
  // its path of the one origin, with what the page already holds.
  for (const url of [
    "app://matter/quarks/weather/ui.js?revision=r1",
    "app://matter/attachments/a1/notes.txt",
    "app://mcp-apps/a-token",
  ]) {
    const held = await asked(url, "app://matter", { "if-none-match": '"r1"' });
    expect([held.status, held.headers.get("etag")], url).toEqual([304, '"r1"']);
  }
  expect(heard.slice(1).map(({ path, headers }) => [path, headers["if-none-match"]])).toEqual([
    ["/quarks/weather/ui.js?revision=r1", '"r1"'],
    ["/attachments/a1/notes.txt", '"r1"'],
    ["/mcp-apps/a-token", '"r1"'],
  ]);
});

test("who may load over app:// is asked before anything is read or forwarded", async () => {
  const { port, heard } = await server((_path, reply) => reply.end("served"));
  const { asked } = await handler(port);
  for (const [url, initiator] of [
    [fileUrl(APP_SERVED.files, "/home/someone/notes.txt"), undefined],
    [fileUrl(APP_SERVED.files, "/home/someone/notes.txt"), "https://foreign.invalid"],
    ["app://mcp-apps/a-token", "app://files"],
    ["app://matter/quarks/weather/ui.js?revision=r1", "https://foreign.invalid"],
    ["app://matter/index.html", "https://foreign.invalid"],
    ["app://other/index.html", "app://matter"],
  ] as const) {
    const refused = await asked(url, initiator);
    expect([refused.status, await refused.text()], url).toEqual([404, "Not found"]);
  }
  expect(heard).toEqual([]);
});

test("with the server unreachable, a forwarded request fails plainly and the page's own files still load", async () => {
  const { asked } = await handler(await closedPort());
  const failed = await asked(fileUrl(APP_SERVED.files, "/home/someone/notes.txt"), "app://matter");
  expect([failed.status, await failed.text()]).toEqual([502, ""]);
  expect((await asked("app://matter/index.html")).status).toBe(200);
});

/** A port that was a listener's and is no longer. */
async function closedPort() {
  const listener = createServer();
  await new Promise<void>((listening) => listener.listen(0, "127.0.0.1", listening));
  const { port } = listener.address() as AddressInfo;
  await new Promise<void>((closed) => listener.close(() => closed()));
  return port;
}
