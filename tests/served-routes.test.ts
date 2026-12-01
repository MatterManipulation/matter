import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { APP_ORIGINS } from "../src/contract/page-files.ts";
import { askedAt } from "../src/renderer/ask-again.ts";
import { appScheme } from "../src/shell/app-scheme.ts";
import {
  FIRST_LOOK,
  FONT,
  IMPORT_MAP,
  listenerServices,
  listening,
  WORDS,
} from "./listener-fixture.ts";

it.live(
  "one origin by path: each route answers from its own path with its own headers, to the shell and a paired device",
  () =>
    Effect.gen(function* () {
      const { files, token, send, signed, device, origin } = yield* listening;
      const { cookie } = yield* device;
      const paired = { cookie, origin };
      const load = (path: string, headers: Record<string, string>) =>
        Effect.promise(() => send("GET", path, headers));
      const disk = `/files/${encodeURIComponent(files.disk)}`;
      const page = "/index.html";
      const packaged = "/quarks/weather/ui.js?revision=r1";
      const attached = "/attachments/a1/attached.html";
      const app = `/mcp-apps/${token}`;

      for (const [who, headers, own] of [
        [
          "the shell",
          signed,
          { matter: "app://matter", files: "app://files", apps: "app://mcp-apps" },
        ],
        [
          "a device",
          paired,
          { matter: origin, files: `${origin}/files/`, apps: `${origin}/mcp-apps/` },
        ],
      ] as const) {
        for (const path of [
          page,
          "/vendor/react.js",
          "/vendor/effect/Effect",
          packaged,
          attached,
          disk,
          app,
        ])
          expect((yield* load(path, headers)).status, `${who}: ${path}`).toBe(200);

        // The page's policy is written for where its asker has it, and only the
        // page's own document signals that it reads CSS insets.
        for (const doc of ["/", page]) {
          const answer = yield* load(doc, headers);
          expect(answer.headers["matter-insets"], `${who}: ${doc}`).toBe("css");
        }
        for (const other of [
          "/vendor/react.js",
          "/vendor/effect/Effect",
          packaged,
          attached,
          disk,
          app,
        ])
          expect((yield* load(other, headers)).headers["matter-insets"], `${who}: ${other}`).toBe(
            undefined,
          );
        const policy = (yield* load(page, headers)).headers["content-security-policy"];
        // Its two inline scripts, the import map and the first paint's, each
        // by its hash, and no other.
        const hash = (text: string) => createHash("sha256").update(text).digest("base64");
        expect(FIRST_LOOK, "index.html's first-look script").not.toBe("");
        expect(policy, who).toContain(
          `script-src 'self' 'sha256-${hash(IMPORT_MAP)}' 'sha256-${hash(FIRST_LOOK)}' 'wasm-unsafe-eval';`,
        );
        expect(policy, who).toContain(`frame-src ${own.files} ${own.apps}`);
        expect((yield* load(packaged, headers)).headers["cache-control"], who).toBe(
          "max-age=31536000, immutable",
        );
        // What is the person's own a device keeps no copy of, past an
        // unpairing or a loss; the window's are as they were.
        for (const path of [disk, attached])
          expect((yield* load(path, headers)).headers["cache-control"], `${who}: ${path}`).toBe(
            who === "a device" ? "no-store" : undefined,
          );
        // A file from the disk is readable by the asker's page alone, and runs
        // as an origin of its own; so does an attachment's copy, never sniffed.
        const file = yield* load(disk, { ...headers, range: "bytes=2-4" });
        expect([file.status, file.body.toString(), file.headers["content-range"]], who).toEqual([
          206,
          "234",
          "bytes 2-4/10",
        ]);
        expect(file.headers["access-control-allow-origin"], who).toBe(own.matter);
        expect(file.headers["content-security-policy"], who).toMatch(/^sandbox allow-scripts/);
        const copy = yield* load(attached, headers);
        expect(
          [copy.headers["content-security-policy"], copy.headers["x-content-type-options"]],
          who,
        ).toEqual(["sandbox", "nosniff"]);
        // An app's document runs as an origin of its own wherever it opens.
        const document = yield* load(app, headers);
        expect(document.headers["content-security-policy"], who).toContain("sandbox allow-scripts");
        expect(document.body.toString(), who).toBe("<!doctype html><p>Forecast</p>");
      }

      // A path out of Matter's files, a folder or a relative path on the disk,
      // each origin's route asked under another's path, and the old prefix,
      // get the empty 404.
      for (const refused of [
        "/..%2Fsecret.txt",
        `/files/${encodeURIComponent(files.root)}`,
        "/files/secret.txt",
        `/${encodeURIComponent(files.disk)}`,
        "/files/index.html",
        `/${token}`,
        "/mcp-apps/vendor/react.js",
        "/matter/index.html",
        `/matter${disk}`,
      ]) {
        const answer = yield* load(refused, signed);
        expect([answer.status, answer.body.length], refused).toEqual([404, 0]);
      }
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live("what the page loads is validated, kept and compressed as each request asks", () =>
  Effect.gen(function* () {
    const { files, send, signed } = yield* listening;
    const load = (path: string, headers: Record<string, string> = {}) =>
      Effect.promise(() => send("GET", path, { ...signed, ...headers }));

    // A page file the page holds is answered 304, with no body; once it
    // changed, its new bytes.
    for (const path of ["/vendor/words.js", "/index.html"]) {
      const first = yield* load(path);
      expect([first.status, first.headers["cache-control"]], path).toEqual([200, "no-cache"]);
      const tag = first.headers.etag ?? "";
      expect(tag, path).toMatch(/^W\/"/);
      const held = yield* load(path, { "if-none-match": tag });
      expect([held.status, held.body.length, held.headers.etag], path).toEqual([304, 0, tag]);
    }
    const words = yield* load("/vendor/words.js");
    yield* Effect.promise(() => writeFile(join(files.ui, "vendor", "words.js"), "changed"));
    const changed = yield* load("/vendor/words.js", {
      "if-none-match": words.headers.etag ?? "",
    });
    expect([changed.status, changed.body.toString()]).toEqual([200, "changed"]);
    yield* Effect.promise(() => writeFile(join(files.ui, "vendor", "words.js"), WORDS));

    // The running package's file, at a URL that names no revision, isn't kept.
    const running = yield* load("/quarks/weather/ui.js.map");
    expect([running.status, running.headers["cache-control"]]).toEqual([200, undefined]);

    // Text is compressed as the request offers, under the same tag, and
    // decodes to the file's bytes; a font is sent as it is.
    const plain = yield* load("/vendor/words.js");
    expect([plain.headers["content-encoding"], plain.body.toString()]).toEqual([undefined, WORDS]);
    for (const [offered, encoding, decoded] of [
      ["gzip, deflate, br", "br", brotliDecompressSync],
      ["gzip;q=1, br;q=0", "gzip", gunzipSync],
    ] as const) {
      const packed = yield* load("/vendor/words.js", { "accept-encoding": offered });
      expect(packed.headers["content-encoding"], offered).toBe(encoding);
      expect(packed.headers.vary, offered).toBe("accept-encoding");
      expect(packed.headers["content-length"], offered).toBeUndefined();
      expect(packed.headers.etag, offered).toBe(plain.headers.etag);
      expect(packed.body.length, offered).toBeLessThan(WORDS.length);
      expect(decoded(packed.body).toString(), offered).toBe(WORDS);
    }
    const font = yield* load("/fonts/face.woff2", { "accept-encoding": "br, gzip" });
    expect([font.headers["content-encoding"], font.body]).toEqual([undefined, FONT]);
    const held = yield* load("/vendor/words.js", {
      "accept-encoding": "br",
      "if-none-match": plain.headers.etag ?? "",
    });
    expect([held.status, held.body.length]).toEqual([304, 0]);

    // A span is sent as the plain bytes of that span.
    const disk = `/files/${encodeURIComponent(files.disk)}`;
    const span = yield* load(disk, { range: "bytes=2-4", "accept-encoding": "br, gzip" });
    expect([span.status, span.headers["content-encoding"], span.body.toString()]).toEqual([
      206,
      undefined,
      "234",
    ]);
  }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live("a package's file is answered whole or by the span asked, as a file from the disk is", () =>
  Effect.gen(function* () {
    const { send, signed } = yield* listening;
    const packaged = "/quarks/weather/ui.js?revision=r1";
    const load = (headers: Record<string, string> = {}, method = "GET") =>
      Effect.promise(() => send(method, packaged, { ...signed, ...headers }));
    const said = (answer: { status: number; headers: Record<string, unknown>; body: Buffer }) => [
      answer.status,
      answer.headers["content-range"],
      answer.headers["content-length"],
      answer.body.toString(),
    ];

    // Whole, it says spans are answered, and is kept for good as before.
    const whole = yield* load();
    expect(said(whole)).toEqual([200, undefined, "18", "export default {};"]);
    expect(whole.headers["accept-ranges"]).toBe("bytes");
    expect(whole.headers["cache-control"]).toBe("max-age=31536000, immutable");
    const tag = whole.headers.etag ?? "";
    // Asked again under a query of its own (`askedAt`), it is the same answer.
    const again = yield* Effect.promise(() => send("GET", askedAt(packaged, 1), signed));
    expect(said(again)).toEqual(said(whole));
    expect([again.headers.etag, again.headers["cache-control"]]).toEqual([
      tag,
      whole.headers["cache-control"],
    ]);

    // A span, and one open at its end, are those bytes, under the same tag.
    const span = yield* load({ range: "bytes=7-13" });
    expect(said(span)).toEqual([206, "bytes 7-13/18", "7", "default"]);
    expect([span.headers.etag, span.headers["cache-control"]]).toEqual([
      tag,
      "max-age=31536000, immutable",
    ]);
    expect(said(yield* load({ range: "bytes=7-" }))).toEqual([
      206,
      "bytes 7-17/18",
      "11",
      "default {};",
    ]);

    // A span past its end gets the whole file, as a file from the disk does.
    expect(said(yield* load({ range: "bytes=18-" }))).toEqual([
      200,
      undefined,
      "18",
      "export default {};",
    ]);

    // `If-Range` naming the file as it is gets the span; naming another, the whole file.
    expect(said(yield* load({ range: "bytes=7-13", "if-range": tag }))).toEqual([
      206,
      "bytes 7-13/18",
      "7",
      "default",
    ]);
    for (const other of ['W/"0-0"', "Wed, 21 Oct 2015 07:28:00 GMT"])
      expect(said(yield* load({ range: "bytes=7-13", "if-range": other })), other).toEqual([
        200,
        undefined,
        "18",
        "export default {};",
      ]);

    // A request that holds the file is answered 304 still, a span or not.
    const held = yield* load({ range: "bytes=7-13", "if-none-match": tag });
    expect([held.status, held.body.length]).toEqual([304, 0]);

    // `HEAD` says what `GET` would, with no body.
    expect(said(yield* load({}, "HEAD"))).toEqual([200, undefined, "18", ""]);
    expect(said(yield* load({ range: "bytes=7-13" }, "HEAD"))).toEqual([
      206,
      "bytes 7-13/18",
      "7",
      "",
    ]);
  }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live(
  "through the shell's forward, the window gets each route's bytes as the listener sends them, and a 304 comes through",
  () =>
    Effect.gen(function* () {
      const { files, token, secret, listener, send, signed } = yield* listening;
      const scheme = yield* appScheme(files.ui, { port: listener.port, secret });
      const asked = (url: string, headers: Record<string, string> = {}) =>
        Effect.promise(async () => {
          const answer = await scheme(
            Object.assign(new Request(url, { headers }), { initiatorOrigin: APP_ORIGINS.matter }),
          );
          return { answer, bytes: Buffer.from(await answer.arrayBuffer()) };
        });
      const disk = encodeURIComponent(files.disk);
      for (const [url, path] of [
        ["app://matter/quarks/weather/ui.js?revision=r1", "/quarks/weather/ui.js?revision=r1"],
        ["app://matter/attachments/a1/attached.html", "/attachments/a1/attached.html"],
        [`app://files/${disk}`, `/files/${disk}`],
        [`app://mcp-apps/${token}`, `/mcp-apps/${token}`],
      ] as const) {
        // Asking for an encoding as no load of Electron's does, the window still gets plain bytes.
        const { answer, bytes } = yield* asked(url, { "accept-encoding": "br, gzip" });
        const direct = yield* Effect.promise(() => send("GET", path, signed));
        expect([answer.status, bytes], url).toEqual([200, direct.body]);
        expect(answer.headers.get("content-encoding"), url).toBeNull();
        expect(answer.headers.get("content-security-policy"), url).toBe(
          direct.headers["content-security-policy"] ?? null,
        );
      }
      for (const url of [
        "app://matter/quarks/weather/ui.js?revision=r1",
        "app://matter/vendor/words.js",
      ]) {
        const tag = (yield* asked(url)).answer.headers.get("etag") ?? "";
        const held = yield* asked(url, { "if-none-match": tag });
        expect([held.answer.status, held.bytes.length], url).toEqual([304, 0]);
      }
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);
