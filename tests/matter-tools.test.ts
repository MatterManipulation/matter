import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { ListToolsResultSchema } from "@modelcontextprotocol/sdk/types.js";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, expect, test } from "vitest";
import { REMOVE_ASK_MS, REMOVE_SETTLE_MS, UNPAIR_THERE_MS } from "../src/contract/computers.ts";
import { makeDeadlineWheel } from "../src/quark-host/deadline-wheel.ts";
import { JsonCheck } from "../src/quark-host/json-check.ts";
import { computersTools } from "../src/quark-host/matter-tools/computers.ts";
import { boundedAsk } from "../src/quark-host/matter-tools/main-requests.ts";
import type { QuarkOffer } from "../src/quark-host/matter-tools/quarks.ts";
import { toolSchema } from "../src/quark-host/matter-tools/table.ts";
import { MATTER_TOOL_DEFINITIONS } from "../src/quark-host/matter-tools.ts";
import {
  askingTools,
  readTools,
  sessionSkills,
  toolDefinition,
} from "../src/quark-host/quark-tools.ts";
import { manifestSchema } from "../src/sdk/build/manifest.ts";
import { validateToolSchema } from "../src/sdk/build/validate-tool-json-schema.ts";
import { inputJsonSchema } from "../src/sdk/build/wire-json-schema.ts";
import type { MatterState, QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { KitStatus, QuarkInstallFailure } from "../src/sdk/desktop.ts";
import type { Problem } from "../src/sdk/errors.ts";
import { issuesText } from "../src/sdk/errors.ts";
import { MATTER_INSTRUCTIONS } from "../src/sdk/matter-instructions.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { failureContent, jsonContent } from "../src/sdk/mcp-results.ts";
import { QUARK_REMOVE_MS, quarkRemoveReplySchema } from "../src/sdk/quark-installs.ts";
import { TOOL_DESCRIPTION_BYTES } from "../src/sdk/service.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";
import type { AgentWindow, WindowReply, WindowRequest } from "../src/sdk/windows.ts";
import { type TestMain, testEndpoint } from "./endpoint-on.ts";
import { testHost } from "./host-fixture.ts";
import { outsideSession } from "./outside-session.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function quark(id: string, title: string, views?: Parameters<typeof viewsManifest>[0]) {
  return {
    manifest: {
      id,
      title,
      version: "1.0.0",
      kit: "2026.11.30.05",
      backend: { entry: "matter/backend.mjs" },
      renderer: "ui.js",
      window: { width: 600, height: 400 },
      icon: "icon.svg",
      views: viewsManifest(views ?? defineViews({ main: { title, params: Schema.Struct({}) } })),
      description: `${title}.`,
      operations: [],
    },
    installation: id,
    revision: "r1",
    enabled: true,
    status: "ready",
    run: 1,
    source: { kind: "folder", path: `/quarks/${id}` },
    rendererUrl: `app://matter/quarks/${id}/ui.js`,
  } satisfies QuarkDescriptor;
}

const pagesViews = defineViews({
  page: {
    title: "Page",
    params: Schema.Struct({
      slug: Schema.String,
      inputs: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    }),
  },
});
const BOARD_BUILD = {
  code: "QUARK_BUILD_FAILED",
  message: "src/index.ts(3,7): error TS2322",
  guidance: "Fix the code and install again.",
};
/** What a quark that runs without its provider says, which agents read too. */
const TALLY_WARNING = "It runs without Counter until Tally is updated for this Counter";
const state: MatterState = {
  hostStatus: "ready",
  permissions: { installations: {}, seeWindows: true },
  quarks: [
    quark("pages", "Pages", pagesViews),
    // It needs setting up: one need on its page, one at a setting's row.
    (() => {
      const greeter = quark("greeter", "Greeter");
      return {
        ...greeter,
        manifest: {
          ...greeter.manifest,
          settingsPages: [{ id: "account", title: "Account" }],
          settingRows: [
            { key: "server", kind: "text" as const, title: "Server", help: "", default: "" },
          ],
        },
        setup: [
          { page: "account", label: "Sign in" },
          { setting: "server", label: "Choose a server", holds: ["greet"] },
        ],
      };
    })(),
    { ...quark("off", "Off"), enabled: false, status: "disabled" },
    // On, with no tools and no window; it failed, and says why.
    (() => {
      const {
        window: _window,
        renderer: _renderer,
        ...manifest
      } = quark("hello", "Hello").manifest;
      return {
        ...quark("hello", "Hello"),
        manifest,
        status: "failed" as const,
        error: "Crashed: hello crashed",
        source: { kind: "folder" as const, path: "/work/hello" },
      };
    })(),
    // Another Matter built it, and building it again for this one failed.
    (() => {
      const {
        window: _window,
        renderer: _renderer,
        ...manifest
      } = quark("board", "Board").manifest;
      return {
        ...quark("board", "Board"),
        manifest,
        status: "unavailable" as const,
        error: "It didn't build",
        rebuild: { failed: BOARD_BUILD },
      };
    })(),
    // It runs, without a quark it uses, which it says; a tool and no window.
    (() => {
      const {
        window: _window,
        renderer: _renderer,
        ...manifest
      } = quark("tally", "Tally").manifest;
      return {
        ...quark("tally", "Tally"),
        manifest: {
          ...manifest,
          operations: [
            {
              name: "matter_tally_count",
              title: "Count",
              description: "Counts.",
              inputSchema: { type: "object" as const, properties: {}, additionalProperties: false },
              annotations: { readOnlyHint: true },
              effect: "read" as const,
              service: "tally.counter",
              member: "count",
            },
          ],
        },
        warnings: [TALLY_WARNING],
      };
    })(),
  ],
};
const pagesWindow: AgentWindow = {
  id: "quark:pages",
  quark: "pages",
  title: "Pages",
  view: "page",
  params: { slug: "reports" },
  placement: "left",
  focused: true,
  minimized: false,
  onScreen: true,
};

/** The MCP endpoint with Matter's tools, main and the shell played by `main`. */
async function endpoint(
  main: (request: WindowRequest) => WindowReply,
  installFailures: () => readonly QuarkInstallFailure[] = () => [],
  outsideTold?: () => string | undefined,
  sources?: TestMain["sources"],
  version?: string,
  kit?: TestMain["kit"],
) {
  const root = await tempFolder("tools");
  const host = testHost([], root);
  await host.start();
  cleanups.push(() => host.dispose());
  const asked: WindowRequest[] = [];
  const windows = async (request: WindowRequest) => {
    asked.push(request);
    await new Promise((resolve) => setTimeout(resolve));
    return main(request);
  };
  const mcp = await testEndpoint(host, root, {
    matter: true,
    state,
    main: {
      windows,
      installFailures,
      ...(sources ? { sources } : {}),
      ...(outsideTold ? { outsideTold } : {}),
      ...(version ? { version } : {}),
      ...(kit ? { kit } : {}),
    },
  });
  cleanups.push(() => mcp.close());
  const token = (await readFile(join(root, "mcp-token"), "utf8")).trim();
  const session = await outsideSession(mcp.url, token);
  const rpc = async (method: string, params?: unknown) => {
    const response = await fetch(mcp.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        ...session,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return (await response.json()).result;
  };
  const tool = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await rpc("tools/call", { name, arguments: args });
    return result.content[0].type === "text" ? JSON.parse(result.content[0].text) : result;
  };
  return { rpc, tool, asked, root, mcp };
}

it.effect(
  "a request of Matter's waits for the person however long they take; only its own work has a deadline",
  () =>
    Effect.gen(function* () {
      const asked = boundedAsk({
        wheel: yield* makeDeadlineWheel,
        ms: QUARK_REMOVE_MS,
        silent: "Matter did not answer",
        reply: quarkRemoveReplySchema,
      });
      const decided = yield* asked(
        ({ turns }) =>
          Effect.gen(function* () {
            turns?.("asking");
            yield* Effect.sleep(40 * 60_000);
            turns?.("confirmed");
            return { ok: true, removed: "notes" };
          }),
        {},
      ).pipe(Effect.forkScoped);
      yield* TestClock.adjust(40 * 60_000);
      expect(yield* Fiber.join(decided)).toEqual({ ok: true, removed: "notes" });
      const stuck = yield* asked(() => Effect.never, {}).pipe(Effect.flip, Effect.forkScoped);
      yield* TestClock.adjust(QUARK_REMOVE_MS + 1);
      // What the agent reads: coded data, where it was `{ error }` marked `isError`.
      expect(failureContent(yield* Fiber.join(stuck))).toEqual(
        jsonContent({
          ok: false,
          code: "MATTER_SILENT",
          message: "Matter did not answer",
          guidance:
            "The outcome is unknown. Inspect the affected state before retrying; use matter_log for any recorded failure.",
        }),
      );
    }),
);

test("Matter's own agents get the skills of the quarks a session lists: none turned off, unavailable or failed", () => {
  const skilled = (id: string, status: QuarkDescriptor["status"]): QuarkDescriptor => ({
    ...quark(id, id),
    status,
    enabled: status !== "disabled",
    skillsFolder: `/home/packages/${id}/skills`,
  });
  expect(
    sessionSkills([
      skilled("ready", "ready"),
      skilled("off", "disabled"),
      skilled("starting", "starting"),
      skilled("unavailable", "unavailable"),
      skilled("failed", "failed"),
      skilled("stopping", "stopping"),
      quark("plain", "Plain"),
    ]),
  ).toEqual([
    "/home/packages/ready/skills",
    "/home/packages/starting/skills",
    "/home/packages/stopping/skills",
  ]);
});

type QuarkOperation = QuarkDescriptor["manifest"]["operations"][number];

test("a listed quark tool keeps discovery and card metadata, with routing policy left in its package", () => {
  const operation: QuarkOperation = {
    name: "matter_sample_send",
    title: "Send",
    description: "Sends it.",
    inputSchema: { type: "object" },
    effect: "write",
    service: "sample.main",
    member: "send",
    permission: "send",
    timeoutMs: 60_000,
    card: "sent",
    execution: { taskSupport: "forbidden" },
    _meta: {
      "matter/permission": "send",
      "matter/timeoutMs": 60_000,
      "matter/card": "sent",
      "matter/asksThePerson": true,
      custom: { kept: true },
    },
  };
  const listed = toolDefinition(operation, "sample");
  expect(listed).not.toHaveProperty("execution");
  expect(listed._meta).toEqual({
    "matter/asksThePerson": true,
    custom: { kept: true },
    ui: { resourceUri: "ui://matter/sample/sent" },
  });
  expect(operation.permission).toBe("send");
  expect(operation.timeoutMs).toBe(60_000);
  expect(operation.card).toBe("sent");
  const base = quark("sample", "Sample");
  const sample: QuarkDescriptor = {
    ...base,
    manifest: { ...base.manifest, operations: [operation] },
  };
  expect(askingTools([sample])).toContain(operation.name);
});

test("listed schemas omit integer and UUID boilerplate while calls keep their original validation", () => {
  const input = Schema.Struct({
    count: Schema.Int,
    id: Schema.String.check(Schema.isUUID()),
    bounded: Schema.Int.check(Schema.isLessThanOrEqualTo(8)),
    name: Schema.String.check(Schema.isPattern(/^tiny$/)),
  });
  const strict = inputJsonSchema(input, 4, "sample");
  const listed = toolDefinition(
    {
      name: "matter_sample_read",
      title: "Read",
      description: "Reads.",
      inputSchema: { ...strict, type: "object" },
      effect: "read",
      service: "sample.main",
      member: "read",
      annotations: { readOnlyHint: true, destructiveHint: true, openWorldHint: false },
    },
    "sample",
  );
  for (const schema of [listed.inputSchema, toolSchema(input, "sample")]) {
    expect(schema.properties).toMatchObject({
      count: { type: "integer" },
      bounded: { maximum: 8 },
      id: { format: "uuid" },
    });
    const fields = schema.properties as Record<string, Record<string, unknown>>;
    expect(fields.count).not.toHaveProperty("maximum");
    expect(fields.id).not.toHaveProperty("pattern");
    expect(validateToolSchema(schema, "input")).toBeUndefined();
  }
  expect(listed.annotations).toEqual({ readOnlyHint: true, openWorldHint: false });
  expect(
    new JsonCheck().problem(
      strict,
      {
        count: Number.MAX_SAFE_INTEGER + 1,
        id: "00000000-0000-0000-0000-000000000000",
        bounded: 8,
        name: "tiny",
      },
      "input",
    ),
  ).toContain("9007199254740991");
  const valid = { count: 1, id: "00000000-0000-0000-0000-000000000000", bounded: 8, name: "tiny" };
  for (const change of [
    { count: Number.MAX_SAFE_INTEGER + 1 },
    { id: "invalid" },
    { bounded: 9 },
    { name: "large" },
  ])
    expect(() => Schema.decodeUnknownSync(input)({ ...valid, ...change })).toThrow();
});

test("the tools a session reads without asking are those tools/list marks read-only: Matter's own so marked and each quark tool declared `read: true`, of a quark the session lists", () => {
  const withTools = (id: string, status: QuarkDescriptor["status"]): QuarkDescriptor => {
    const { manifest } = quark(id, id);
    const operation = (name: string, read: boolean): QuarkOperation => ({
      name: `matter_${id}_${name}`,
      title: name,
      description: "A quark's own.",
      inputSchema: { type: "object" },
      // As the build writes a tool declared `read: true`.
      annotations: { readOnlyHint: read },
      effect: read ? "read" : "write",
      service: `${id}.agent`,
      member: name,
    });
    const operations = [operation("read", true), operation("edit", false)];
    return { ...quark(id, id), status, manifest: { ...manifest, operations } };
  };
  const reads = readTools([withTools("projects", "ready"), withTools("off", "disabled")]);
  expect(reads).toContain("matter_projects_read");
  expect(reads).not.toContain("matter_projects_edit");
  // A quark turned off lists no tools, so none of its reads.
  expect(reads).not.toContain("matter_off_read");
  // Matter's own: a read-only one in, one that changes something out.
  expect(reads).toContain(MATTER_TOOLS.skill);
  expect(reads).not.toContain(MATTER_TOOLS.quarkInstall);
});

test("the tools of Matter's that ask the person on every call that acts are marked so where tools/list lists them, and only they", () => {
  const marked = MATTER_TOOL_DEFINITIONS.filter(
    (tool) => tool._meta?.["matter/asksThePerson"] === true,
  ).map((tool) => tool.name);
  expect(marked.sort()).toEqual(
    [
      MATTER_TOOLS.scheduleSet,
      MATTER_TOOLS.scheduleRemove,
      MATTER_TOOLS.secretRequest,
      MATTER_TOOLS.quarkRemove,
      MATTER_TOOLS.quarkSwitch,
      MATTER_TOOLS.quarkInstall,
      MATTER_TOOLS.marketplaceAdd,
      MATTER_TOOLS.marketplaceRemove,
      MATTER_TOOLS.remoteAccessSet,
      MATTER_TOOLS.computerRemove,
      MATTER_TOOLS.computerUpdate,
    ].sort(),
  );
  expect([...askingTools([])].sort()).toEqual(marked);
  // None of them only reads: a tool is one or the other.
  expect(readTools([]).filter((tool) => marked.includes(tool))).toEqual([]);
});

test("each of Matter's tools says what it is for and when, in at most two sentences and 240 bytes", () => {
  const long = MATTER_TOOL_DEFINITIONS.flatMap(({ name, description = "" }) => {
    const bytes = Buffer.byteLength(description, "utf8");
    const sentences = description.match(/[.!?](?=\s|$)/g)?.length ?? 0;
    return bytes > TOOL_DESCRIPTION_BYTES || sentences > 2
      ? [`${name}: ${bytes} bytes, ${sentences} sentences`]
      : [];
  });
  expect(long).toEqual([]);
});

// Each step bounds its own wait; the tool's must outlast them all, or it
// answers silent while Remove goes on, and is cut before X forgets Y.
test("an agent's Remove has time for its helpers' stop, the unpair there and the home's write", () => {
  const remove = computersTools[MATTER_TOOLS.computerRemove];
  expect(remove.deadlineMs).toBeGreaterThan(REMOVE_SETTLE_MS + REMOVE_ASK_MS + UNPAIR_THERE_MS);
});

test("Matter's tools list carries no field nothing reads: no deadline, no JSON Schema dialect", () => {
  for (const tool of MATTER_TOOL_DEFINITIONS) {
    expect(tool, tool.name).not.toHaveProperty("deadlineMs");
    expect(tool.inputSchema, tool.name).not.toHaveProperty("$schema");
  }
});

// The published schema drops a check's words, so a pair of fields says it in their own.
test("matter_skill's fields say a quark and a skill go together", () => {
  const tool = MATTER_TOOL_DEFINITIONS.find(({ name }) => name === MATTER_TOOLS.skill);
  const fields = tool?.inputSchema.properties as Record<string, { description?: string }>;
  expect(fields.quark?.description).toContain("with skill");
  expect(fields.skill?.description).toContain("with quark");
});

test("Matter's instructions send an agent to a quark's skill", () => {
  expect(MATTER_INSTRUCTIONS).toContain(MATTER_TOOLS.skill);
});

test("Matter's own tools sit beside the quarks' on the MCP endpoint", async () => {
  const { rpc } = await endpoint(() => ({ ok: true, windows: [], layout }));
  // An agent connecting learns where to start, before calling anything.
  const { instructions } = await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  expect(instructions).toContain("matter_windows");
  expect(instructions).toContain("matter_quark_guide");
  // No quark runs, so none has a skill to list: Matter's own alone.
  expect(instructions).toBe(MATTER_INSTRUCTIONS);
  const listed = await rpc("tools/list");
  // A client parses the whole list with the SDK: one tool it rejects hides them all.
  expect(ListToolsResultSchema.safeParse(listed).success).toBe(true);
  const { tools } = listed;
  expect(tools.map((tool: { name: string }) => tool.name)).toEqual([
    "matter_windows",
    "matter_window_open",
    "matter_window_close",
    "matter_screenshot",
    "matter_record",
    "matter_window_read",
    "matter_quark_guide",
    "matter_quarks",
    "matter_log",
    "matter_marketplaces",
    "matter_marketplace_add",
    "matter_marketplace_remove",
    "matter_quark_install",
    "matter_quark_install_folder",
    "matter_quark_remove",
    "matter_quark_switch",
    "matter_quark_restart",
    "matter_quark_source",
    "matter_quark_upstream",
    "matter_quark_operations",
    "matter_quark_call",
    "matter_skill",
    "matter_task",
    "matter_task_cancel",
    "matter_gluons",
    "matter_secret_request",
    "matter_schedules",
    "matter_schedule_set",
    "matter_schedule_remove",
    "matter_schedule_run",
    "matter_html_preview",
    "matter_html_render",
    "matter_engines",
    "matter_subagent_start",
    "matter_subagent_send",
    "matter_subagent_stop",
    "matter_subagent_answer",
    "matter_subagent_read",
    "matter_subagent_wait",
    "matter_remote_access",
    "matter_remote_access_set",
    "matter_remote_access_pair",
    "matter_computers",
    "matter_computer_add",
    "matter_computer_rename",
    "matter_computer_remove",
    "matter_computer_update",
    "matter_appearance",
  ]);
  expect(tools[1].inputSchema.properties.placement.enum).toEqual([
    "left",
    "right",
    "top",
    "bottom",
    "maximized",
    "tiled",
    "mini",
  ]);
});

/** The window area's layout, as the shell reports it with every list. */
const layout = { name: "tiles", placements: ["left", "right", "maximized", "tiled"] as const };

test("matter_windows reports each window's place and the views every enabled quark offers", async () => {
  const { tool } = await endpoint(() => ({ ok: true, windows: [pagesWindow], layout }));
  expect(await tool("matter_windows")).toEqual({
    windows: [pagesWindow],
    layout,
    quarks: [
      {
        id: "pages",
        title: "Pages",
        views: {
          page: {
            title: "Page",
            params: {
              type: "object",
              properties: {
                slug: { type: "string" },
                inputs: {
                  type: "object",
                  additionalProperties: { type: "string" },
                },
              },
              required: ["slug"],
              additionalProperties: false,
            },
          },
        },
      },
      {
        id: "greeter",
        title: "Greeter",
        views: {
          main: {
            title: "Greeter",
            params: { type: "object", properties: {}, additionalProperties: false },
          },
        },
      },
    ],
  });
});

test("a quark's tools carry its own prefix, so none takes another quark's name or Matter's", () => {
  const { manifest } = quark("pages", "Pages");
  const operation = (name: string, member = "list") => ({
    name,
    title: "List",
    description: "A quark's own.",
    inputSchema: { type: "object" },
    effect: "read",
    service: "pages.agent",
    member,
  });
  const refusal = (...operations: ReturnType<typeof operation>[]) => {
    const parsed = Schema.decodeUnknownResult(manifestSchema, { onExcessProperty: "error" })({
      ...manifest,
      operations,
    });
    return Result.isFailure(parsed) ? issuesText(parsed.failure) : undefined;
  };
  expect(refusal(operation("matter_pages_list"))).toBeUndefined();
  for (const name of ["matter_board_list", "matter_windows", "pages_list", "matter_pages_"])
    expect(refusal(operation(name)), name).toContain(JSON.stringify(name));
  // Two tools of one name: an agent could reach only the first.
  expect(
    refusal(operation("matter_pages_list"), operation("matter_pages_list", "listAll")),
  ).toContain("matter_pages_list");
});

test("a view's back arrow goes to another of its views, one that needs no params", () => {
  const { manifest } = quark("pages", "Pages", pagesViews);
  const refusal = (views: Record<string, { parent?: string; required?: string[] }>) => {
    const parsed = Schema.decodeUnknownResult(manifestSchema, { onExcessProperty: "error" })({
      ...manifest,
      views: Object.fromEntries(
        Object.entries(views).map(([name, { parent, required = [] }]) => [
          name,
          { title: name, params: { type: "object", required }, parent },
        ]),
      ),
    });
    return Result.isFailure(parsed) ? issuesText(parsed.failure) : undefined;
  };
  expect(refusal({ shelf: {}, book: { parent: "shelf", required: ["id"] } })).toBeUndefined();
  // Each names the view and the parent it gave.
  const cases: [Record<string, { parent?: string; required?: string[] }>, string][] = [
    [{ book: { parent: "shelf" } }, "shelf"],
    [{ book: { parent: "book" } }, "book"],
    [{ shelf: { required: ["id"] }, book: { parent: "shelf" } }, "shelf"],
  ];
  for (const [views, parent] of cases) {
    expect(refusal(views)).toContain("book");
    expect(refusal(views)).toContain(parent);
  }
});

test("an agent reads where each setup need is met: the Settings tab, and the setting's row on it", async () => {
  const { tool } = await endpoint(() => ({ ok: true }));
  const { quarks } = await tool("matter_quarks");
  expect(quarks.find((each: { id: string }) => each.id === "greeter").setup).toEqual([
    { label: "Sign in", page: "Settings" },
    { label: "Choose a server", page: "Settings", setting: "Server", holds: ["greet"] },
  ]);
});

test("an agent reads a quark's build failure whole in its detail, beside the line the person reads", async () => {
  const { tool } = await endpoint(() => ({ ok: true }));
  const compact = (await tool("matter_quarks")).quarks.find(
    (each: { id: string }) => each.id === "board",
  );
  expect(compact).toEqual({
    id: "board",
    title: "Board",
    description: "Board.",
    status: "unavailable",
    problem: "It didn't build",
  });
  expect(await tool("matter_quarks", { quark: "board" })).toMatchObject({
    id: "board",
    problem: "It didn't build",
    buildProblem: BOARD_BUILD,
  });
});

test("matter_quarks is compact by default, and gives full detail and live paths for one quark", async () => {
  const { tool, root } = await endpoint(() => ({ ok: true }));
  const { quarks } = await tool("matter_quarks");
  for (const quark of quarks) {
    expect(quark).not.toHaveProperty("tools");
    expect(quark).not.toHaveProperty("source");
    expect(quark).not.toHaveProperty("dataDir");
    expect(quark).not.toHaveProperty("version");
    expect(quark).not.toHaveProperty("warnings");
    expect(quark).not.toHaveProperty("buildProblem");
    expect(quark).not.toHaveProperty("secrets");
    expect(quark).not.toHaveProperty("contract");
  }
  const detail = await tool("matter_quarks", { quark: "tally" });
  expect(detail).toMatchObject({
    id: "tally",
    status: "ready",
    warnings: [TALLY_WARNING],
    dataDir: join(root, "quarks", "tally"),
    paths: {
      home: root,
      workshop: join(root, "workshop"),
      cli: join(root, "bin", "matter-quark"),
    },
  });
  expect(await tool("matter_quarks", { quark: "unknown-quark" })).toMatchObject({
    ok: false,
    code: "UNKNOWN_QUARK",
  });
});

test("an agent reads which quarks have an update: a marketplace's with its version, which the person takes, and a changed quark's original's", async () => {
  const commit = "a".repeat(40);
  const offers: Record<string, QuarkOffer> = {
    board: { update: { commit: "b".repeat(40), version: "2.0.0" } },
    pages: { upstreamUpdate: { commit, version: "1.1.0" } },
  };
  const { tool } = await endpoint(() => ({ ok: true }), undefined, undefined, {
    write: async () => ({ folder: "" }),
    upstream: async () => ({}),
    updateOf: (id) => offers[id],
  });
  const { quarks } = await tool("matter_quarks");
  expect(quarks).toContainEqual(
    expect.objectContaining({
      id: "board",
      update: { commit: "b".repeat(40), version: "2.0.0" },
    }),
  );
  expect(quarks).toContainEqual(
    expect.objectContaining({ id: "pages", upstreamUpdate: { commit, version: "1.1.0" } }),
  );
  const greeter = quarks.find((each: { id: string }) => each.id === "greeter");
  expect(greeter).not.toHaveProperty("update");
  expect(greeter).not.toHaveProperty("upstreamUpdate");
});

test("an agent reads every install and update that failed, the person's too, beside the quarks", async () => {
  const failure = (
    quark: string,
    kind: QuarkInstallFailure["kind"],
    by: QuarkInstallFailure["by"],
  ) =>
    ({
      id: `f-${quark}`,
      quark,
      title: quark,
      kind,
      by,
      source: { kind: "folder", path: `/work/${quark}` },
      reason: "It doesn't build",
      problem: {
        code: "QUARK_BUILD_FAILED",
        message: "The quark doesn't build",
        report: `${quark}.ts(1,1)`,
      },
    }) satisfies QuarkInstallFailure;
  let failed: QuarkInstallFailure[] = [
    failure("atlas", "install", "person"),
    failure("notes", "update", "agent"),
    failure("board", "rebuild", "matter"),
  ];
  const { tool } = await endpoint(
    () => ({ ok: true }),
    () => failed,
  );
  // A rebuild's is its quark's buildProblem; the others list whole.
  expect((await tool("matter_quarks")).failedInstalls).toEqual([
    { quark: "atlas", title: "atlas", kind: "install", problem: failed[0]?.problem },
    { quark: "notes", title: "notes", kind: "update", problem: failed[1]?.problem },
  ]);
  failed = [];
  expect((await tool("matter_quarks")).failedInstalls).toBeUndefined();
});

test("matter_quarks says Matter's kit only while it isn't ready, and the workshop's problem only when there is one", async () => {
  let kit: KitStatus = { status: "preparing" };
  let workshopProblem: Problem | undefined;
  const { tool } = await endpoint(
    () => ({ ok: true }),
    undefined,
    undefined,
    undefined,
    undefined,
    () => ({ kit, ...(workshopProblem ? { workshopProblem } : {}) }),
  );
  const kitOf = async () => {
    const { kit: said, workshopProblem: workshop } = await tool("matter_quarks");
    return { kit: said, workshopProblem: workshop };
  };
  expect(await kitOf()).toEqual({ kit: { status: "preparing" }, workshopProblem: undefined });
  const problem = {
    code: "KIT_UNAVAILABLE",
    message: "Matter's tools for building quarks aren't ready",
    guidance: "Restart Matter, and reinstall it if this stays.",
    report: "tar exited with code 2",
  };
  kit = { status: "failed", problem };
  expect(await kitOf()).toEqual({ kit: { status: "failed", problem }, workshopProblem: undefined });
  // Ready is the ordinary day: no key at all.
  kit = { status: "ready" };
  const ready = await tool("matter_quarks");
  expect(ready).not.toHaveProperty("kit");
  expect(ready).not.toHaveProperty("workshopProblem");
  workshopProblem = {
    code: "WORKSHOP_LINKED",
    message: "Agents can't build quarks with this Matter as it's set up",
  };
  expect(await kitOf()).toEqual({ kit: undefined, workshopProblem });
});

test("an agent reads what a quark that runs says it runs without, as the person does", async () => {
  const { tool } = await endpoint(() => ({ ok: true }));
  expect(await tool("matter_quarks", { quark: "tally" })).toMatchObject({
    id: "tally",
    status: "ready",
    warnings: [TALLY_WARNING],
  });
  expect(await tool("matter_quarks", { quark: "pages" })).not.toHaveProperty("warnings");
});

test("an agent finds a quark that doesn't run, why, where it came from, and its log", async () => {
  const { tool, root } = await endpoint(() => ({ ok: true }));
  expect((await tool("matter_quarks")).quarks).toContainEqual({
    id: "hello",
    title: "Hello",
    description: "Hello.",
    status: "failed",
    problem: "Crashed: hello crashed",
  });
  expect(await tool("matter_quarks", { quark: "hello" })).toEqual({
    id: "hello",
    title: "Hello",
    description: "Hello.",
    version: "1.0.0",
    status: "failed",
    problem: "Crashed: hello crashed",
    source: { kind: "folder", path: "/work/hello" },
    // Where its data stays, for a quark that will use it.
    dataDir: join(root, "quarks", "hello"),
    paths: {
      home: root,
      workshop: join(root, "workshop"),
      cli: join(root, "bin", "matter-quark"),
    },
  });
  await mkdir(join(root, "logs"), { recursive: true });
  await writeFile(
    join(root, "logs", "hello.log"),
    [
      "starting 1.0.0",
      "ready",
      "failed: Crashed: hello crashed",
      "  Error: hello crashed",
      "",
    ].join("\n"),
  );
  expect(await tool("matter_log", { quark: "hello" })).toEqual({
    matter: {
      log: join(root, "logs", "hello.log"),
      text: "starting 1.0.0\nready\nfailed: Crashed: hello crashed\n  Error: hello crashed",
    },
    quark: { log: join(root, "logs", "hello.quark.log"), text: "" },
  });
  // Pages has no log yet; a name that isn't a quark's reads nothing.
  expect(await tool("matter_log", { quark: "pages" })).toMatchObject({
    matter: { text: "" },
    quark: { text: "" },
  });
  expect(await tool("matter_log", { quark: "../logs/hello" })).toMatchObject({
    code: "UNKNOWN_QUARK",
  });
  // With no quark, Matter's own: every failure whole, and its agents'; one not written yet reads empty.
  await writeFile(
    join(root, "logs", "_matter.log"),
    "A quark change failed: GIT_NETWORK: The repository's host can't be reached\nfatal: unable to access\n",
  );
  expect(await tool("matter_log", {})).toEqual({
    matter: {
      log: join(root, "logs", "_matter.log"),
      text: "A quark change failed: GIT_NETWORK: The repository's host can't be reached\nfatal: unable to access",
    },
    agent: { log: join(root, "logs", "_agent.log"), text: "" },
  });
});

test("an agent reads a log by its lines, newest first, a page at a time, a line too long to send cut", async () => {
  const { tool, root } = await endpoint(() => ({ ok: true }));
  await mkdir(join(root, "logs"), { recursive: true });
  const lines = Array.from({ length: 1_000 }, (_, at) => `line ${at} ${"é".repeat(20)}`);
  const long = `the long one ${"ü".repeat(6_000)} end`;
  await writeFile(join(root, "logs", "hello.log"), `${[...lines, long].join("\n")}\n`);
  // The first page of each log is its newest lines; a line too long to send is
  // cut, saying how long it is.
  const first = await tool("matter_log", { quark: "hello" });
  const newest: string[] = first.matter.text.split("\n");
  expect(newest.at(-1)).toMatch(/^the long one ü+… \(cut: this line is 12\d{3} bytes\)$/);
  expect(newest.at(-2)).toBe(lines.at(-1));
  expect(first.matter.before).toBe(newest.length);
  expect(first.quark).toEqual({ log: join(root, "logs", "hello.quark.log"), text: "" });
  // Older pages of one log by `before`, until there is no more.
  const pages = [newest.slice(0, -1)];
  let before: number | undefined = first.matter.before;
  while (before !== undefined) {
    const page: { text: string; before?: number } = (
      await tool("matter_log", { quark: "hello", log: "matter", before })
    ).matter;
    pages.unshift(page.text.split("\n"));
    before = page.before;
  }
  expect(pages.flat()).toEqual(lines);
  expect(await tool("matter_log", { quark: "hello", log: "agent" })).toMatchObject({
    code: "INVALID_INPUT",
  });
});

test("Matter's own tools answer within the bound a quark's tools do", async () => {
  const { tool } = await endpoint((request) =>
    request.action === "read" ? { ok: true, outline: "button Go\n".repeat(10_000) } : { ok: true },
  );
  // A tool with no narrower input: the agent tells the person.
  expect(await tool("matter_window_read", { id: "quark:pages" })).toMatchObject({
    ok: false,
    code: "RESULT_TOO_LARGE",
    guidance: expect.stringContaining("tell the person"),
  });
  // A declared failure is an answer too: one that echoes a long input is bounded the same.
  expect(await tool("matter_skill", { quark: "q".repeat(70_000), skill: "x" })).toMatchObject({
    ok: false,
    code: "RESULT_TOO_LARGE",
  });
});

test("Git and folder installs each require their own source and refuse the other's fields", async () => {
  const git = MATTER_TOOL_DEFINITIONS.find(({ name }) => name === "matter_quark_install");
  const folder = MATTER_TOOL_DEFINITIONS.find(({ name }) => name === "matter_quark_install_folder");
  expect(git?.inputSchema.required).toEqual(["url"]);
  expect(folder?.inputSchema.required).toEqual(["folder"]);
  // Each well under the 1,876 bytes the two-in-one took; `replace` says what stays,
  // both carry `on` for another computer, and `matter_quark_install` carries the
  // optional marketplace `list` pin identity.
  expect(Buffer.byteLength(JSON.stringify(git))).toBeLessThan(1_460);
  expect(Buffer.byteLength(JSON.stringify(folder))).toBeLessThan(1_160);
  const { tool } = await endpoint(() => ({ ok: true }));
  const url = "https://example.com/quark.git";
  for (const input of [
    {},
    { folder: "/work" },
    { git: { url } },
    { url, folder: "/work" },
    { url, upstream: "a".repeat(40) },
  ])
    expect(await tool("matter_quark_install", input)).toMatchObject({ code: "INVALID_INPUT" });
  for (const input of [
    {},
    { folder: "relative" },
    { folder: "/work", url },
    { folder: "/work", replace: true, upstream: "a".repeat(40) },
  ])
    expect(await tool("matter_quark_install_folder", input)).toMatchObject({
      code: "INVALID_INPUT",
    });
});

test("input that doesn't fit one of Matter's tools is refused, coded, naming what doesn't fit and its current inputSchema", async () => {
  const { tool, asked } = await endpoint(() => ({ ok: true }));
  const schemaOf = (name: string) =>
    MATTER_TOOL_DEFINITIONS.find((definition) => definition.name === name)?.inputSchema;
  expect(await tool("matter_quark_install_folder", { folder: "workshop/probe" })).toEqual({
    inputSchema: schemaOf("matter_quark_install_folder"),
    ok: false,
    code: "INVALID_INPUT",
    message: "The tool could not use those details.",
    guidance:
      "Give the input in the shape of the tool's inputSchema.\nThat input doesn't fit matter_quark_install_folder: folder: must be an absolute path.",
  });
  expect(await tool("matter_quark_install", {})).toMatchObject({
    code: "INVALID_INPUT",
    message: "The tool could not use those details.",
    guidance: expect.stringContaining("url"),
    inputSchema: schemaOf("matter_quark_install"),
  });
  expect(
    await tool("matter_quark_install", { git: { url: "https://example.com/q.git" } }),
  ).toMatchObject({
    code: "INVALID_INPUT",
    message: "The tool could not use those details.",
    guidance: expect.stringContaining("git"),
    inputSchema: schemaOf("matter_quark_install"),
  });
  expect(await tool("matter_window_open", { quark: "pages", size: "big" })).toMatchObject({
    code: "INVALID_INPUT",
    message: "The tool could not use those details.",
    guidance: expect.stringContaining("size"),
    inputSchema: schemaOf("matter_window_open"),
  });
  expect(await tool("matter_quark_guide", { topic: "nothing" })).toMatchObject({
    code: "INVALID_INPUT",
    message: "The tool could not use those details.",
    guidance: expect.stringContaining("topic"),
    inputSchema: schemaOf("matter_quark_guide"),
  });
  expect(await tool("matter_quark_call", { operation: "get" })).toMatchObject({
    code: "INVALID_INPUT",
    inputSchema: schemaOf("matter_quark_call"),
  });
  // A tool that takes nothing says so, where dropping the input would read as having used it.
  for (const name of ["matter_windows", "matter_schedules"])
    expect(await tool(name, { quark: "pages" }), name).toMatchObject({
      code: "INVALID_INPUT",
      message: "The tool could not use those details.",
      guidance: expect.stringContaining("no fields"),
      inputSchema: schemaOf(name),
    });
  // Unknown fields on matter_quarks are still refused.
  expect(await tool("matter_quarks", { extra: "pages" })).toMatchObject({
    code: "INVALID_INPUT",
    message: "The tool could not use those details.",
    inputSchema: schemaOf("matter_quarks"),
  });
  expect(asked).toEqual([]);
});

test("an open is checked against the quark's views before anything opens", async () => {
  const { tool, asked } = await endpoint((request) =>
    request.action === "open" ? { ok: true, window: pagesWindow } : { ok: true },
  );
  expect(await tool("matter_window_open", { quark: "off" })).toMatchObject({
    ok: false,
    code: "UNKNOWN_QUARK",
    quarks: ["pages", "greeter"],
  });
  expect(await tool("matter_window_open", { quark: "settings" })).toMatchObject({
    code: "WINDOW_NOT_ALLOWED",
  });
  expect(await tool("matter_window_open", { quark: "conversation" })).toEqual({
    ok: false,
    code: "WINDOW_NOT_ALLOWED",
    message: expect.any(String),
  });
  // A quark with neither a window nor tools gives what it gives in Settings.
  expect(await tool("matter_window_open", { quark: "hello" })).toEqual({
    ok: false,
    code: "NO_WINDOW",
    message: "Hello has no window and no tools.",
    guidance: "Use Settings for this quark.",
  });
  expect(await tool("matter_window_open", { quark: "tally" })).toMatchObject({
    code: "NO_WINDOW",
    message: "Tally has no window.",
    guidance: "Use its tools instead.",
  });
  expect(await tool("matter_window_open", { quark: "pages", view: "list" })).toMatchObject({
    code: "UNKNOWN_VIEW",
    views: ["page"],
  });
  // Its own views only: a name every object has is none of them.
  for (const view of ["constructor", "toString", "__proto__"])
    expect(await tool("matter_window_open", { quark: "pages", view })).toMatchObject({
      code: "UNKNOWN_VIEW",
      views: ["page"],
    });
  expect(
    await tool("matter_window_open", { quark: "pages", view: "page", params: { slug: 7 } }),
  ).toMatchObject({ code: "INVALID_PARAMS", guidance: expect.any(String) });
  expect(await tool("matter_window_open", { quark: "pages", view: "page" })).toMatchObject({
    code: "INVALID_PARAMS",
  });
  expect(asked).toEqual([]);

  expect(
    await tool("matter_window_open", {
      quark: "pages",
      params: { slug: "reports", inputs: { app: "a1" } },
      placement: "left",
    }),
  ).toEqual(pagesWindow);
  await tool("matter_window_open", { quark: "greeter", view: "main" });
  await tool("matter_window_open", { quark: "greeter", placement: "right" });
  await tool("matter_window_open", {
    quark: "pages",
    view: "page",
    params: { slug: "reports" },
    window: "quark:pages#2",
  });
  expect(asked).toEqual([
    {
      action: "open",
      quark: "pages",
      view: "page",
      params: { slug: "reports", inputs: { app: "a1" } },
      placement: "left",
    },
    { action: "open", quark: "greeter", view: "main", params: {} },
    { action: "open", quark: "greeter", placement: "right" },
    {
      action: "open",
      quark: "pages",
      view: "page",
      params: { slug: "reports" },
      window: "quark:pages#2",
    },
  ]);
});

test("refusals from main and the shell arrive as coded data, and a screenshot as an image", async () => {
  let seeing = false;
  const { rpc, tool } = await endpoint((request) => {
    if (request.action === "close")
      return request.id === "settings"
        ? { ok: false, code: "WINDOW_NOT_ALLOWED", message: "Settings is the person's own." }
        : { ok: true };
    if (request.action === "screenshot")
      return seeing
        ? { ok: true, png: "iVBORw0KGgo=" }
        : {
            ok: false,
            code: "SCREENSHOT_DISABLED",
            message: "Seeing Matter's windows is off.",
            guidance: "Settings → Agent",
          };
    return { ok: true };
  });
  expect(await tool("matter_window_close", { id: "quark:pages" })).toEqual({ ok: true });
  expect(await tool("matter_window_close", { id: "settings" })).toMatchObject({
    ok: false,
    code: "WINDOW_NOT_ALLOWED",
  });
  expect(await tool("matter_screenshot")).toEqual({
    ok: false,
    code: "SCREENSHOT_DISABLED",
    message: "Seeing Matter's windows is off.",
    guidance: "Settings → Agent",
  });
  seeing = true;
  expect(
    await rpc("tools/call", { name: "matter_screenshot", arguments: { id: "quark:pages" } }),
  ).toEqual({ content: [{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }] });
});

test("outside agents hear who the person is after Matter's instructions; Matter's own agents hear it in their sessions", async () => {
  const line = "The person: Ada, architect at a small studio.";
  const { rpc, mcp } = await endpoint(
    () => ({ ok: true, windows: [], layout }),
    () => [],
    () => line,
  );
  const initialize = {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  };
  const outside = await rpc("initialize", initialize);
  expect(outside.instructions).toContain("matter_windows");
  expect(outside.instructions.endsWith(line)).toBe(true);
  const own = await fetch(mcp.url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${mcp.agentToken}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: initialize }),
  });
  const { instructions } = (await own.json()).result;
  expect(instructions).toContain("matter_windows");
  expect(instructions).not.toContain(line);
});

test("the endpoint names itself by the Matter that runs it", async () => {
  const { rpc } = await endpoint(
    () => ({ ok: true, windows: [], layout }),
    () => [],
    undefined,
    undefined,
    "2026.11.14.09",
  );
  const { serverInfo } = await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  expect(serverInfo).toEqual({ name: "matter", version: "2026.11.14.09" });
});
