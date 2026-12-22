import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, vi } from "vitest";

const GMAIL = "2701e52f-b826-4aaf-8b25-11f2a97c98b0";
const PLAIN = "c0449015-4acb-47b6-b9ac-e6e98e884328";
const ICON = `https://assets.claude.com/${"5".repeat(40)}.svg?w=128&fit=max&auto=format`;
const gmail = {
  _id: "wf.1",
  title: "Gmail",
  slug: "gmail",
  oneLiner: 'Search "your" {inbox}',
  iconUrl: ICON,
  serverUrl: "https://GmailMCP.googleapis.com:443/mcp/v1",
  type: "remote",
  categories: ["topic-email-messages"],
  directoryUrl: `https://claude.ai/directory/${GMAIL}`,
};
const plain = {
  ...gmail,
  _id: "connector.2",
  title: "Plain",
  oneLiner: null,
  iconUrl: "https://example.com/tracker.png",
  serverUrl: "http://example.com/mcp",
  directoryUrl: `https://claude.ai/directory/${PLAIN}`,
};

/** The page as Next.js streams it: one text cut into pushes anywhere. */
function claudePage(entries: readonly object[]) {
  const text = `1:["$","main",null,{"items":${JSON.stringify(entries)}}]\n`;
  const cut = text.indexOf("Gmail") + 2;
  return [text.slice(0, cut), text.slice(cut)]
    .map((part) => JSON.stringify([1, part]).replaceAll("<", "\\u003c"))
    .map((push) => `<script>self.__next_f.push(${push})</script>`)
    .join("");
}

let answer: (url: string, init: RequestInit) => Promise<Response>;
const asked: string[] = [];

/** A fresh module: what one test kept is never another's. */
const catalog = Effect.promise(() => import("../src/agent/drivers/connector-catalog.ts"));

beforeEach(() => {
  vi.resetModules();
  asked.length = 0;
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    asked.push(url);
    return answer(url, init);
  });
});
afterEach(() => void vi.unstubAllGlobals());

describe("Claude's public connector list", () => {
  it.effect("reads Claude's remote connectors once each, with only trusted links", () =>
    Effect.gen(function* () {
      const local = { ...gmail, _id: "local", type: "local" };
      const elsewhere = { ...gmail, _id: "else", directoryUrl: "https://example.com/directory" };
      answer = async () => new Response(claudePage([gmail, plain, local, elsewhere, gmail]));
      assert.deepStrictEqual(yield* (yield* catalog).claudeCatalog, [
        {
          id: GMAIL,
          name: "Gmail",
          description: 'Search "your" {inbox}',
          icon: ICON,
          url: `https://claude.ai/directory/${GMAIL}`,
          address: "https://gmailmcp.googleapis.com/mcp/v1",
        },
        { id: PLAIN, name: "Plain", url: `https://claude.ai/directory/${PLAIN}` },
      ]);
    }),
  );

  it.effect("shares one read, keeps it for 15 minutes, then reads on the next request", () =>
    Effect.gen(function* () {
      answer = async () => new Response(claudePage([gmail]));
      const { claudeCatalog } = yield* catalog;
      yield* Effect.all([claudeCatalog, claudeCatalog], { concurrency: 2 });
      yield* TestClock.adjust("14 minutes");
      yield* claudeCatalog;
      assert.strictEqual(asked.length, 1);
      yield* TestClock.adjust("2 minutes");
      assert.strictEqual(asked.length, 1);
      yield* claudeCatalog;
      assert.strictEqual(asked.length, 2);
    }),
  );

  it.effect("refuses a changed, failed or oversized page and reads again when asked", () =>
    Effect.gen(function* () {
      const { claudeCatalog } = yield* catalog;
      const pages = [
        () => new Response("<html>A new page</html>"),
        () => new Response(claudePage([gmail]), { status: 503 }),
        () => new Response(claudePage([gmail]) + " ".repeat(16 * 1024 * 1024)),
      ];
      for (const page of pages) {
        answer = async () => page();
        assert.strictEqual((yield* Effect.flip(claudeCatalog))._tag, "ENGINE_REFUSED");
      }
      answer = async () => new Response(claudePage([gmail]));
      assert.strictEqual((yield* claudeCatalog).length, 1);
    }),
  );

  it.effect("stops a page that never answers", () =>
    Effect.gen(function* () {
      let stopped = false;
      answer = (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            stopped = true;
            reject(signal.reason);
          });
        });
      const reading = yield* Effect.forkScoped(Effect.flip((yield* catalog).claudeCatalog));
      yield* TestClock.adjust("20 seconds");
      assert.strictEqual((yield* Fiber.join(reading))._tag, "ENGINE_REFUSED");
      assert.isTrue(stopped);
    }),
  );
});
