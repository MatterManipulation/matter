import { afterEach, expect, test, vi } from "vitest";
import worker from "../site/worker.ts";

/** R2 as the Worker reads it: objects by key, and a range read as R2 answers
 * one, an open-ended range with its offset alone. */
function bucket(objects: Record<string, Buffer>) {
  const asked: string[] = [];
  return {
    asked,
    env: {
      ASSETS: { fetch: async () => new Response("a page", { status: 200 }) },
      BUILDS: {
        list: async () => ({ objects: Object.keys(objects).map((key) => ({ key })) }),
        async get(key: string, options?: { range?: Headers }) {
          asked.push(key);
          const bytes = objects[key];
          if (!bytes) return null;
          const from = /^bytes=(\d+)-$/.exec(options?.range?.get("range") ?? "")?.[1];
          const offset = from === undefined ? 0 : Number(from);
          return {
            body: new Response(new Uint8Array(bytes.subarray(offset))).body as ReadableStream,
            httpEtag: '"e"',
            size: bytes.length,
            ...(from === undefined ? {} : { range: { offset } }),
            writeHttpMetadata: (headers: Headers) =>
              headers.set("content-type", "application/octet-stream"),
          };
        },
      },
    },
  };
}

const archive = Buffer.from("0123456789");
const latest = Buffer.from('{"version":"2026.11.01.21"}');
const ask = (env: ReturnType<typeof bucket>["env"], path: string, range?: string) =>
  worker.fetch(
    new Request(`https://mattermanipulation.com${path}`, range ? { headers: { range } } : {}),
    env as never,
  );

test("the Worker serves a platform's latest.json and the archive the release names, whole", async () => {
  const { env } = bucket({
    "updates/darwin-arm64/latest.json": latest,
    "updates/darwin-arm64/Matter-2026.11.01.21.tar.gz": archive,
  });
  const manifest = await ask(env, "/updates/darwin-arm64/latest.json");
  expect([manifest.status, await manifest.text()]).toEqual([200, latest.toString()]);
  const whole = await ask(env, "/updates/darwin-arm64/Matter-2026.11.01.21.tar.gz");
  expect([whole.status, whole.headers.get("content-length"), await whole.text()]).toEqual([
    200,
    "10",
    "0123456789",
  ]);
});

test("a Mac's and a Windows PC's installer is served, resumed as an archive is", async () => {
  const { env } = bucket({
    "updates/darwin-x64/Matter-2026.11.01.21.dmg": archive,
    "updates/win32-arm64/Matter-2026.11.01.21.exe": archive,
  });
  expect(await (await ask(env, "/updates/darwin-x64/Matter-2026.11.01.21.dmg")).text()).toBe(
    "0123456789",
  );
  const rest = await ask(env, "/updates/win32-arm64/Matter-2026.11.01.21.exe", "bytes=4-");
  expect([rest.status, await rest.text()]).toEqual([206, "456789"]);
});

test("a resumed download gets the rest, and a Content-Range that ends at the last byte", async () => {
  const { env } = bucket({ "updates/linux-x64/Matter-2026.11.01.21.tar.gz": archive });
  const rest = await ask(env, "/updates/linux-x64/Matter-2026.11.01.21.tar.gz", "bytes=4-");
  expect(rest.status).toBe(206);
  expect(rest.headers.get("content-range")).toBe("bytes 4-9/10");
  expect(rest.headers.get("content-length")).toBe("6");
  expect(await rest.text()).toBe("456789");
});

test("only what a release writes is an update: other names, versions and platforms are the page's", async () => {
  const { env, asked } = bucket({});
  for (const path of [
    "/updates/darwin-arm64/Matter-1.2.3.tar.gz",
    "/updates/darwin-arm64/Matter-2026.11.1.21.tar.gz",
    "/updates/plan9-mips/latest.json",
    "/updates/darwin-arm64/other.json",
    "/updates/darwin-arm64/../latest.json",
    // Another system's installer, or a page's download, under a platform's folder.
    "/updates/darwin-arm64/Matter-2026.11.01.21.exe",
    "/updates/linux-x64/Matter-2026.11.01.21.dmg",
    "/updates/linux-x64/Matter-2026.11.01.21.deb",
    "/updates/win32-x64/Matter-2026.11.01.zip",
    "/updates/darwin-arm64/Matter-2026.11.01.21-arm64.dmg",
  ])
    expect(await (await ask(env, path)).text()).toBe("a page");
  expect(asked).toEqual([]);
  expect((await ask(env, "/updates/win32-x64/latest.json")).status).toBe(404);
  expect(asked).toEqual(["updates/win32-x64/latest.json"]);
});

test("the download listing and route serve the Android APK only when it is in the bucket", async () => {
  const empty = bucket({ "android.aab": archive }).env;
  expect(await (await ask(empty, "/download/")).json()).toEqual([]);
  expect((await ask(empty, "/download/android")).status).toBe(404);

  const { env } = bucket({ android: archive, "android.aab": archive });
  expect(await (await ask(env, "/download/")).json()).toEqual(["android"]);
  const apk = await ask(env, "/download/android");
  expect([apk.status, await apk.text()]).toEqual([200, "0123456789"]);
});

const COMMIT = "a".repeat(40);
afterEach(() => vi.unstubAllGlobals());

/** The marketplace's bucket as the Worker reads it, beside the builds'. */
function marketplace(objects: Record<string, Buffer>) {
  const { env, asked } = bucket({});
  const read: string[] = [];
  const objectOf = (key: string) => {
    read.push(key);
    const bytes = objects[key];
    if (!bytes) return null;
    return {
      body: new Response(new Uint8Array(bytes)).body as ReadableStream,
      httpEtag: '"m"',
      size: bytes.length,
      writeHttpMetadata: () => {},
    };
  };
  return {
    env: { ...env, MARKETPLACE: { get: async (key: string) => objectOf(key) } },
    read,
    asked,
  };
}
const listing = Buffer.from('{"version":1}');
const tarball = Buffer.from("archive bytes");
const objects = {
  "marketplace/v1/listing.json": listing,
  "marketplace/v2/listing.json": Buffer.from('{"version":2}'),
  [`marketplace/archives/quark-draw/${COMMIT}.tar.gz`]: tarball,
};

test("serves the listing, briefly cached, and each archive, immutable, to anyone, asking nothing else", async () => {
  const outside = vi.fn(async () => new Response("unexpected", { status: 500 }));
  vi.stubGlobal("fetch", outside);
  const { env, read } = marketplace(objects);
  const listed = await ask(env as never, "/marketplace/v1/listing.json");
  expect([listed.status, await listed.text()]).toEqual([200, listing.toString()]);
  expect(listed.headers.get("cache-control")).toBe("public, max-age=60");
  expect(listed.headers.get("content-type")).toBe("application/json");
  const later = await ask(env as never, "/marketplace/v2/listing.json");
  expect(await later.text()).toBe('{"version":2}');
  const archive = await ask(env as never, `/marketplace/archives/quark-draw/${COMMIT}.tar.gz`);
  expect([archive.status, await archive.text()]).toEqual([200, tarball.toString()]);
  expect(archive.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect(archive.headers.get("content-length")).toBe(String(tarball.length));
  expect(read).toEqual([
    "marketplace/v1/listing.json",
    "marketplace/v2/listing.json",
    `marketplace/archives/quark-draw/${COMMIT}.tar.gz`,
  ]);
  expect(outside).not.toHaveBeenCalled();
});

test("nothing else under /marketplace/ is served, nor read from any bucket", async () => {
  const outside = vi.fn(async () => new Response("unexpected", { status: 500 }));
  vi.stubGlobal("fetch", outside);
  const { env, read, asked } = marketplace(objects);
  for (const path of [
    "/marketplace/head",
    `/marketplace/archive/quarks/${COMMIT}`,
    `/marketplace/archives/quark-draw/${COMMIT}`,
    "/marketplace/archives/quark-draw/main.tar.gz",
    `/marketplace/archives/../${COMMIT}.tar.gz`,
    `/marketplace/archives/a/b/${COMMIT}.tar.gz`,
    "/marketplace/v1/other.json",
    "/marketplace/",
    "/quarks.json",
  ]) {
    const answer = await ask(env as never, path);
    expect([path, answer.status]).toEqual([path, path === "/quarks.json" ? 200 : 404]);
  }
  expect(read).toEqual([]);
  expect(asked).toEqual([]);
  expect(outside).not.toHaveBeenCalled();
});

test("a listing or an archive not published is not found, and not cached", async () => {
  const { env } = marketplace({});
  for (const path of [
    "/marketplace/v1/listing.json",
    `/marketplace/archives/quark-draw/${COMMIT}.tar.gz`,
  ]) {
    const answer = await ask(env as never, path);
    expect(answer.status).toBe(404);
    expect(answer.headers.get("cache-control")).toBe("no-store");
  }
});
