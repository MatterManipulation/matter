import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Schema from "effect/Schema";
import { afterEach, expect, test } from "vitest";
import type { DrawnPage } from "../src/contract/desk-web.ts";
import { STRICT } from "../src/home/file.ts";
import type { PageDraft } from "../src/home/transcript.ts";
import { MATTER_AGENT } from "../src/quark-host/callers.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import type { MatterState } from "../src/sdk/contracts.ts";
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import { PAGE_HTML_LIMIT, PAGE_TITLE_MAX } from "../src/sdk/pages.ts";
import { pageInputSchema } from "../src/sdk/pages-schema.ts";
import { agentRequest, type TestMain, testEndpoint, testTools } from "./endpoint-on.ts";
import { testHost } from "./host-fixture.ts";
import { outsideSession } from "./outside-session.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const state: MatterState = {
  hostStatus: "ready",
  permissions: { installations: {}, seeWindows: true },
  quarks: [],
};
const page = "<!doctype html><p>Hello</p>";

/** Matter's endpoint with main's pages played by the test: each draw answers
 * `drawn`, each quark agent's life is its record (`lives` counts them), and
 * each page shown is kept with the conversation it went to. */
async function endpoint(
  drawn: DrawnPage | undefined = { height: 120, console: [] },
  { remadeWhileDrawing = false } = {},
) {
  const root = await tempFolder("page-tools");
  const draws: { html: string; seen: boolean }[] = [];
  const shown: { agent: ConversationAddress; page: PageDraft }[] = [];
  let lives = 1;
  const pages: NonNullable<TestMain["pages"]> = {
    draw: async (html, seen) => {
      draws.push({ html, seen });
      if (remadeWhileDrawing) lives += 1;
      if (!drawn) throw new Error("No page drawn");
      return seen ? { ...drawn, png: "iVBORw0KGgo=" } : drawn;
    },
    show: async (agent, page) => {
      if (agent.kind === "quark" && agent.record !== `life-${lives}`)
        throw matterFailureOf({ code: "AGENT_GONE", message: "That agent isn't there any more." });
      shown.push({ agent, page });
    },
  };
  // Each quark agent as its record says now: the life it is in.
  const describeAgent = async () => ({
    record: `life-${lives}`,
    quark: { id: "projects", title: "Projects" },
    name: "Builder",
  });
  const host = testHost([], root, { describeAgent });
  cleanups.push(() => host.runtime.dispose());
  const mcp = await testEndpoint(host, root, { matter: true, state, main: { pages } });
  cleanups.push(() => mcp.close());
  const outside = (await readFile(join(root, "mcp-token"), "utf8")).trim();
  const tokens = {
    outside,
    matter: mcp.agentToken,
    builder: mcp.issueAgentToken({ installation: "inst-a", key: "builder" }),
  };
  /** A tool's answer as the agent holding `token` reads it. */
  const session = await outsideSession(mcp.url, outside);
  const call = async (as: keyof typeof tokens, name: string, args: Record<string, unknown>) => {
    const response = await fetch(mcp.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${tokens[as]}`,
        ...(as === "outside" ? session : {}),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const { content } = (await response.json()).result as {
      content: ({ type: "text"; text: string } | { type: "image"; mimeType: string })[];
    };
    const [first, ...rest] = content;
    return { value: first?.type === "text" ? JSON.parse(first.text) : undefined, rest };
  };
  return { call, draws, shown };
}

test("a page an agent shows goes into its own conversation alone, Matter's agent's or a quark agent's", async () => {
  const { call, shown, draws } = await endpoint();
  expect((await call("matter", "matter_html_render", { html: page, title: "Hi" })).value).toEqual({
    shown: true,
    height: 120,
  });
  expect((await call("builder", "matter_html_render", { html: page })).value).toEqual({
    shown: true,
    height: 120,
  });
  expect(shown).toEqual([
    { agent: { kind: "matter" }, page: { html: page, height: 120, title: "Hi" } },
    {
      agent: { kind: "quark", installation: "inst-a", key: "builder", record: "life-1" },
      page: { html: page, height: 120 },
    },
  ]);
  // Its height is measured, never seen: nothing is captured to show it.
  expect(draws.map(({ seen }) => seen)).toEqual([false, false]);
});

test("a quark agent made again under its key while the page draws doesn't get it", async () => {
  const { call, shown } = await endpoint(undefined, { remadeWhileDrawing: true });
  const { value } = await call("builder", "matter_html_render", { html: page });
  expect(value).toMatchObject({ ok: false, code: "AGENT_GONE" });
  expect(shown).toEqual([]);
});

test("an agent outside Matter has no conversation of Matter's to show a page in", async () => {
  const { call, shown, draws } = await endpoint();
  const { value } = await call("outside", "matter_html_render", { html: page });
  expect(value).toMatchObject({ ok: false, code: "PAGE_NO_CONVERSATION" });
  expect(shown).toEqual([]);
  expect(draws).toEqual([]);
});

test("a page that draws nothing isn't shown", async () => {
  const { call, shown } = await endpoint({ height: 0, console: [] });
  const { value } = await call("matter", "matter_html_render", { html: "<div></div>" });
  expect(value).toMatchObject({ ok: false, code: "PAGE_EMPTY" });
  expect(shown).toEqual([]);
});

test("a page past the limit is refused before anything draws it", async () => {
  const { call, shown, draws } = await endpoint();
  const html = "x".repeat(PAGE_HTML_LIMIT + 1);
  for (const tool of ["matter_html_render", "matter_html_preview"])
    expect((await call("matter", tool, { html })).value).toMatchObject({
      ok: false,
      code: "INVALID_INPUT",
    });
  expect((await call("matter", "matter_html_render", { html: "" })).value).toMatchObject({
    ok: false,
    code: "INVALID_INPUT",
  });
  expect(draws).toEqual([]);
  expect(shown).toEqual([]);
});

test("a check answers the page's height and console, and a PNG of it, for any agent", async () => {
  const drawn: DrawnPage = {
    height: 900,
    console: [{ level: "error", text: "Uncaught ReferenceError: d3 is not defined" }],
    more: 3,
  };
  const { call, shown, draws } = await endpoint(drawn);
  const { value, rest } = await call("outside", "matter_html_preview", { html: page });
  expect(value).toEqual(drawn);
  expect(rest).toEqual([{ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }]);
  expect(draws).toEqual([{ html: page, seen: true }]);
  expect(shown).toEqual([]);
});

test("without Matter's app to draw them, the page tools say so", async () => {
  const root = await tempFolder("page-tools");
  const tools = testTools(root, { state });
  cleanups.push(() => tools.dispose());
  const result = await tools.call(
    "matter_html_preview",
    { html: page },
    agentRequest(MATTER_AGENT),
  );
  const [first] = result.content;
  expect(JSON.parse(first?.type === "text" ? first.text : "{}")).toMatchObject({
    ok: false,
    code: "PAGES_UNAVAILABLE",
  });
});

test("a page title counts code points after trimming and refuses excess fields", () => {
  const title = "🌍".repeat(PAGE_TITLE_MAX);
  expect(
    Schema.decodeUnknownSync(pageInputSchema)(
      { html: "<p>Hello</p>", title: ` ${title} ` },
      STRICT,
    ),
  ).toEqual({ html: "<p>Hello</p>", title });
  expect(
    Schema.decodeUnknownResult(pageInputSchema)(
      { html: "<p>Hello</p>", title: `${title}x` },
      STRICT,
    )._tag,
  ).toBe("Failure");
  expect(
    Schema.decodeUnknownResult(pageInputSchema)(
      { html: "<p>Hello</p>", title, extra: true },
      STRICT,
    )._tag,
  ).toBe("Failure");
});
