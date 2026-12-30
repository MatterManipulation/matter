import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { test } from "vitest";
import { appDocument } from "../src/agent/drivers/mcp-apps.ts";
import { appDocumentUrl as documentAt, mayLoad } from "../src/contract/app-frames.ts";
import { APP_SERVED } from "../src/contract/start.ts";
import { Connection } from "../src/door/connection.ts";
import { Connections } from "../src/door/connections.ts";
import { AppServers } from "../src/home/app-servers.ts";
import { STRICT } from "../src/home/file.ts";
import type { JsonValue } from "../src/sdk/json.ts";
import { APP_DOCUMENT_BYTES, APP_RESULT_LIMIT } from "../src/sdk/mcp-apps.ts";
import { toolAppSchema } from "../src/sdk/mcp-apps-schema.ts";
import { WindowDesk } from "../src/server/desks.ts";
import { AppDocuments, appPage } from "../src/server/mcp-apps.ts";
import { onHome } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";
import { testSides } from "./test-connection.ts";

/** Where the app's frame loads document `token`. */
const appDocumentUrl = (token: string) => documentAt(APP_SERVED.apps, token);

const opened = (home: string) =>
  Layer.build(onHome(home, AppServers.layer)).pipe(
    Effect.flatMap((context) => Effect.provide(AppServers, context)),
  );
const reopened = (home: string) =>
  AppServers.use((s) => s.current).pipe(Effect.provide(onHome(home, AppServers.layer)));

const document = (meta?: JsonValue) => ({
  uri: "ui://weather/forecast",
  mimeType: "text/html;profile=mcp-app",
  text: "<!doctype html><p>Forecast</p>",
  ...(meta ? { meta } : {}),
});
const directives = (policy: string) =>
  Object.fromEntries(
    policy.split("; ").map((directive) => {
      const [name = "", ...sources] = directive.split(" ");
      return [name, sources];
    }),
  );

test("an app's frame loads what its resource declares and nothing else", () => {
  const closed = directives(appPage(document()).policy);
  expect(closed["default-src"]).toEqual(["'none'"]);
  expect(closed["connect-src"]).toEqual(["'none'"]);
  expect(closed["frame-src"]).toEqual(["'none'"]);
  expect(closed["script-src"]).toEqual(["'unsafe-inline'"]);
  const declared = appPage(
    document({
      ui: {
        csp: {
          connectDomains: ["https://api.weather.example"],
          resourceDomains: ["https://*.cdn.example"],
        },
        prefersBorder: true,
      },
    }),
  );
  const open = directives(declared.policy);
  expect(open["connect-src"]).toEqual(["https://api.weather.example"]);
  expect(open["script-src"]).toEqual(["'unsafe-inline'", "https://*.cdn.example"]);
  expect(open["img-src"]).toContain("https://*.cdn.example");
  expect(declared.prefersBorder).toBe(true);
  // A declaration that is more than origins, or a document that isn't an app's, is refused.
  for (const sneaky of ["*", "https://ok.example 'unsafe-eval'", "https://ok.example/path"])
    expect(() => appPage(document({ ui: { csp: { connectDomains: [sneaky] } } }))).toThrow(
      expect.objectContaining({ code: "APP_POLICY_INVALID" }),
    );
  expect(() => appPage({ ...document(), mimeType: "text/plain" })).toThrow(
    expect.objectContaining({ code: "APP_NOT_HTML" }),
  );
});

/** Matter's page, the parent of its own frames. */
const MATTER_PAGE = ["app://matter/index.html"];
const weatherIdentity = { digest: "a".repeat(64), declared: "your settings", reached: "weather" };
const bound = {
  owner: { kind: "matter" as const },
  app: {
    engine: "claude" as const,
    session: "s1",
    server: "weather",
    identity: weatherIdentity,
    call: "s1:toolu_1",
  },
};

/** A connection of the test's own, until `end`. */
const connect = Effect.gen(function* () {
  const scope = yield* Scope.make();
  const connection = yield* Connections.use((connections) =>
    connections.open("window", testSides().sides),
  ).pipe(Scope.provide(scope));
  return { connection, end: Scope.close(scope, Exit.void) };
});

/** App documents, for `body`, asked by a connection of the test's own. */
/** The app documents with a desk that holds what their frames may load, as
 * the shell does, which `frameMayLoad` asks by the same rule. */
const onDocuments = <A, E>(
  body: (
    documents: AppDocuments["Service"],
    frameMayLoad: (raw: string, parents: readonly string[]) => Effect.Effect<boolean>,
  ) => Effect.Effect<A, E, AppDocuments | Connection | Connections>,
) => {
  const frames = new Map<string, readonly string[]>();
  const desk = Layer.succeed(WindowDesk, {
    allowFrames: (token: string, origins: readonly string[]) =>
      Effect.sync(() => void frames.set(token, origins)),
    forgetFrames: (token: string) => Effect.sync(() => void frames.delete(token)),
  } as unknown as WindowDesk["Service"]);
  return Effect.gen(function* () {
    const { connection } = yield* connect;
    return yield* body(yield* AppDocuments, (raw, parents) =>
      Effect.sync(() => mayLoad(frames, raw, parents)),
    ).pipe(Effect.provideService(Connection, connection));
  }).pipe(
    Effect.provide(Layer.mergeAll(AppDocuments.layer.pipe(Layer.provide(desk)), Connections.layer)),
  );
};
const status = (response: Response) => response.status;

it.effect(
  "a page an agent showed is served as a document no app's call is bound to, and no conversation hears it close",
  () =>
    onDocuments((documents) =>
      Effect.gen(function* () {
        const told: unknown[] = [];
        yield* documents.closed((closed) => told.push(closed));
        const token = yield* documents.add(undefined, {
          html: "<p>Chart</p>",
          policy: "default-src 'none'",
          frames: [],
        });
        const url = new URL(appDocumentUrl(token));
        const served = yield* documents.serve(url);
        expect(yield* Effect.promise(() => served.text())).toBe("<p>Chart</p>");
        expect(served.headers.get("content-security-policy")).toBe("default-src 'none'");
        expect(yield* Effect.flip(documents.get(token))).toMatchObject({
          code: "APP_DOCUMENT_CLOSED",
        });
        yield* documents.close(token);
        expect(status(yield* documents.serve(url))).toBe(404);
        expect(told).toEqual([]);
      }).pipe(Effect.scoped),
    ),
);

it.effect(
  "main serves an app's document under its policy while its frame has it open, by its address alone",
  () =>
    onDocuments((documents, frameMayLoad) =>
      Effect.gen(function* () {
        const page = appPage(document());
        const token = yield* documents.add(bound, page);
        const url = new URL(appDocumentUrl(token));
        expect(url.protocol).toBe("app:");
        const served = yield* documents.serve(url);
        expect(served.status).toBe(200);
        expect(yield* Effect.promise(() => served.text())).toBe(page.html);
        expect(served.headers.get("content-security-policy")).toBe(page.policy);
        expect(status(yield* documents.serve(new URL(`${url.href}?x=1`)))).toBe(404);
        expect(status(yield* documents.serve(new URL("app://mcp-apps/unknown")))).toBe(404);
        // A frame in Matter's page may load an open document's address, and only that.
        expect(yield* frameMayLoad(url.href, MATTER_PAGE)).toBe(true);
        expect(yield* frameMayLoad(`${url.href}?x=1`, MATTER_PAGE)).toBe(false);
        expect(yield* frameMayLoad(`app://mcp-apps/${"0".repeat(32)}`, MATTER_PAGE)).toBe(false);
        expect(yield* frameMayLoad(`app://matter/${token}`, MATTER_PAGE)).toBe(false);
        expect(yield* documents.get(token)).toEqual(bound);
        yield* documents.close(token);
        expect(yield* frameMayLoad(url.href, MATTER_PAGE)).toBe(false);
        expect(status(yield* documents.serve(url))).toBe(404);
        expect(yield* Effect.flip(documents.get(token))).toMatchObject({
          code: "APP_DOCUMENT_CLOSED",
        });
      }),
    ),
);

it.effect(
  "a connection's end closes every app document it opened, and tells each one's conversation; another connection's stay open",
  () =>
    onDocuments((documents, frameMayLoad) =>
      Effect.gen(function* () {
        const told: unknown[] = [];
        yield* documents.closed((closed) => told.push(closed));
        const leaving = yield* connect;
        const asLeaving = Effect.provideService(Connection, leaving.connection);
        const first = yield* asLeaving(documents.add(bound, appPage(document())));
        const second = yield* asLeaving(documents.add(bound, appPage(document())));
        const staying = yield* documents.add(bound, appPage(document()));
        // Its frame closing tells once.
        yield* documents.close(first);
        expect(told).toEqual([{ token: first, owner: bound.owner }]);
        yield* leaving.end;
        expect(told).toEqual([
          { token: first, owner: bound.owner },
          { token: second, owner: bound.owner },
        ]);
        expect(yield* frameMayLoad(appDocumentUrl(second), MATTER_PAGE)).toBe(false);
        expect(yield* Effect.flip(documents.get(second))).toMatchObject({
          code: "APP_DOCUMENT_CLOSED",
        });
        expect(yield* frameMayLoad(appDocumentUrl(staying), MATTER_PAGE)).toBe(true);
      }).pipe(Effect.scoped),
    ),
);

it.effect(
  "a frame under an app's document loads only the origins it declared for its frames, and Matter's own frames none of them",
  () =>
    onDocuments((documents, frameMayLoad) =>
      Effect.gen(function* () {
        const token = yield* documents.add(
          bound,
          appPage(
            document({
              ui: {
                csp: { frameDomains: ["https://charts.example", "https://*.maps.example:8443"] },
              },
            }),
          ),
        );
        const may = frameMayLoad;
        const app = [appDocumentUrl(token), ...MATTER_PAGE];
        expect(yield* may("https://charts.example/embed", app)).toBe(true);
        expect(yield* may("https://tiles.maps.example:8443/", app)).toBe(true);
        // However deep, under the document's own declaration.
        const deeper = ["https://charts.example/embed", ...app];
        expect(yield* may("https://charts.example/legend", deeper)).toBe(true);
        expect(yield* may("https://elsewhere.example/", deeper)).toBe(false);
        for (const undeclared of [
          "https://elsewhere.example/",
          "http://charts.example/",
          "https://charts.example:444/",
          "https://maps.example:8443/",
          "https://tiles.maps.example/",
          appDocumentUrl(token),
        ])
          expect(yield* may(undeclared, app)).toBe(false);
        // Matter's own frames, the app's among them, stay as strict as before.
        expect(yield* may("https://charts.example/embed", MATTER_PAGE)).toBe(false);
        yield* documents.close(token);
        expect(yield* may("https://charts.example/embed", app)).toBe(false);
      }),
    ),
);

it.effect(
  "an app's document has a size cap, and main keeps a cap of their pages, dropping the oldest its frame loaded and never one still to load",
  () =>
    onDocuments((documents) =>
      Effect.gen(function* () {
        const html = (fill: string, bytes: number) => fill.repeat(bytes);
        expect(
          yield* Effect.flip(
            documents.add(bound, {
              html: html("x", APP_DOCUMENT_BYTES + 1),
              policy: "",
              frames: [],
            }),
          ),
        ).toMatchObject({ code: "APP_DOCUMENT_TOO_LARGE" });
        // Bytes, not characters: "é" is two of them.
        expect(
          yield* Effect.flip(
            documents.add(bound, {
              html: html("é", APP_DOCUMENT_BYTES / 2 + 1),
              policy: "",
              frames: [],
            }),
          ),
        ).toMatchObject({ code: "APP_DOCUMENT_TOO_LARGE" });
        const page = { html: html("x", APP_DOCUMENT_BYTES), policy: "", frames: [] };
        const tokens = yield* Effect.all(
          Array.from({ length: 8 }, () => documents.add(bound, page)),
        );
        const served = (token: string) =>
          Effect.map(documents.serve(new URL(appDocumentUrl(token))), status);
        // None loaded yet: a ninth waits for room, rather than leaving one blank.
        expect(yield* Effect.flip(documents.add(bound, page))).toMatchObject({
          code: "APP_DOCUMENTS_BUSY",
        });
        expect(yield* served(tokens[1] ?? "")).toBe(200);
        const ninth = yield* documents.add(bound, page);
        expect(yield* Effect.all([...tokens, ninth].map(served))).toEqual([
          200, 404, 200, 200, 200, 200, 200, 200, 200,
        ]);
        // Its frame loaded it long since: its calls still go where it was bound.
        expect(yield* documents.get(tokens[1] ?? "")).toEqual(bound);
      }),
    ),
);
test("an app's document past its size cap is refused before it is decoded", () => {
  const over = "x".repeat(APP_DOCUMENT_BYTES + 1);
  expect(() => appDocument({ contents: [{ uri: "ui://w", text: over }] }, "ui://w")).toThrow(
    expect.objectContaining({ _tag: "APP_DOCUMENT_TOO_LARGE" }),
  );
  const blob = Buffer.from(over).toString("base64");
  expect(() => appDocument({ contents: [{ uri: "ui://w", blob }] }, "ui://w")).toThrow(
    expect.objectContaining({ _tag: "APP_DOCUMENT_TOO_LARGE" }),
  );
  const fits = Buffer.from("<p>ok</p>").toString("base64");
  expect(appDocument({ contents: [{ uri: "ui://w", blob: fits }] }, "ui://w").text).toBe(
    "<p>ok</p>",
  );
});

it.effect(
  "which servers' apps change things without asking is the person's, by each server's identity, kept in a strict file of main's",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("app-servers"));
      const servers = yield* opened(home);
      const weather = { engine: "claude" as const, server: "weather", identity: weatherIdentity };
      expect(yield* servers.allows(weather)).toBe(false);
      const since = yield* servers.revision;
      yield* Effect.all(
        [servers.allow(weather, since), servers.allow({ ...weather, engine: "codex" }, since)],
        { concurrency: "unbounded" },
      );
      const reloaded = yield* opened(home);
      expect(yield* reloaded.allows(weather)).toBe(true);
      // The same name on another engine may be another server: each is allowed apart.
      expect(yield* reloaded.allows({ ...weather, engine: "codex" })).toBe(true);
      expect(yield* reloaded.allows({ ...weather, server: "maps" })).toBe(false);
      // Declared elsewhere, or reconfigured, it is another server, which the person is asked about.
      const changed = { ...weather, identity: { ...weatherIdentity, digest: "b".repeat(64) } };
      expect(yield* reloaded.allows(changed)).toBe(false);
      expect(yield* reloaded.current).toEqual([weather, { ...weather, engine: "codex" }]);
      yield* Effect.promise(() =>
        writeFile(
          join(home, "app-servers.json"),
          JSON.stringify({ allowed: [{ engine: "claude", server: "x" }] }),
        ),
      );
      // A strict file: one that doesn't fit is read as none trusted, never written over.
      const strict = yield* opened(home);
      expect(yield* strict.allows(weather)).toBe(false);
      expect(yield* Effect.flip(strict.allow(weather, yield* strict.revision))).toMatchObject({
        code: "APP_SERVERS_UNREADABLE",
      });
    }),
);

it.effect(
  "the person takes an allow back: written, heard, and its apps' changing calls asked again from then on",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("app-servers"));
      const servers = yield* opened(home);
      const weather = { engine: "claude" as const, server: "weather", identity: weatherIdentity };
      const codex = { ...weather, engine: "codex" as const };
      yield* servers.allow(weather, yield* servers.revision);
      yield* servers.allow(codex, yield* servers.revision);
      const heard: unknown[] = [];
      yield* servers.heard((allowed) => heard.push(allowed));
      yield* servers.revoke(weather);
      expect(yield* servers.allows(weather)).toBe(false);
      expect(yield* servers.allows(codex)).toBe(true);
      expect(heard).toEqual([[codex]]);
      expect(yield* reopened(home)).toEqual([codex]);
      // Taking back what isn't allowed changes nothing, and says nothing.
      yield* servers.revoke(weather);
      expect(heard).toHaveLength(1);
    }),
);

it.effect(
  "a record without unasked: true is refused as unreadable, allows nothing, and leaves the file alone",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("app-servers"));
      const weather = { engine: "claude" as const, server: "weather", identity: weatherIdentity };
      const maps = { ...weather, server: "maps" };
      const before = JSON.stringify({ allowed: [weather, { ...maps, unasked: true }] });
      yield* Effect.promise(() => writeFile(join(home, "app-servers.json"), before));
      const servers = yield* opened(home);
      expect(yield* servers.allows(weather)).toBe(false);
      expect(yield* servers.allows(maps)).toBe(false);
      expect(yield* servers.current).toEqual([]);
      expect(
        yield* Effect.flip(servers.allow({ ...weather, server: "notes" }, yield* servers.revision)),
      ).toMatchObject({ code: "APP_SERVERS_UNREADABLE" });
      expect(yield* Effect.promise(() => readFile(join(home, "app-servers.json"), "utf8"))).toBe(
        before,
      );
    }),
);

it.effect(
  "an Always allow chosen during a call that a Remove came after isn't kept: the call's choice never undoes the Remove",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("app-servers"));
      const servers = yield* opened(home);
      const weather = { engine: "claude" as const, server: "weather", identity: weatherIdentity };
      // A call starts; meanwhile another of its server's calls is always allowed, and the person removes it.
      const since = yield* servers.revision;
      yield* servers.allow(weather, yield* servers.revision);
      yield* servers.revoke(weather);
      yield* servers.allow(weather, since);
      expect(yield* servers.allows(weather)).toBe(false);
      expect(yield* reopened(home)).toEqual([]);
      // A call that starts after the Remove keeps its choice.
      yield* servers.allow(weather, yield* servers.revision);
      expect(yield* servers.allows(weather)).toBe(true);
    }),
);

test("an app result refuses extra fields, excess bytes and non-JSON numbers", () => {
  const decode = Schema.decodeUnknownSync(toolAppSchema, STRICT);
  const app = {
    server: "sample",
    digest: "a".repeat(64),
    resource: "ui://sample",
    session: "one",
    result: { answer: [true, null, 42] },
  };
  expect(decode(app).result).toEqual(app.result);
  for (const value of [
    { ...app, extra: true },
    { ...app, result: "x".repeat(APP_RESULT_LIMIT) },
    { ...app, result: { value: Infinity } },
  ])
    expect(() => decode(value)).toThrow();
});

test("app policy ignores extension fields and refuses invalid access settings", () => {
  expect(
    appPage({
      uri: "ui://test",
      text: "ok",
      meta: { extra: true, ui: { extra: true, csp: { extra: true } } },
    }),
  ).toMatchObject({ html: "ok", prefersBorder: false, frames: [] });
  const policies: JsonValue[] = [
    { csp: { connectDomains: ["https://example.org/path"] } },
    { csp: { connectDomains: Array(65).fill("https://example.org") } },
    { prefersBorder: "yes" },
  ];
  for (const ui of policies)
    expect(() => appPage({ uri: "ui://test", text: "ok", meta: { ui } })).toThrow(
      expect.objectContaining({ code: "APP_POLICY_INVALID" }),
    );
});
