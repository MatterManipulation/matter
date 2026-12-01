import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { defineService } from "@matter/sdk";
import { Call, defineQuark, implement } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { afterEach, expect, test } from "vitest";
import { type InstalledQuark, readManifest } from "../src/home/registry.ts";
import { AgentTools } from "../src/quark-host/agent-tools.ts";
import {
  type ComputerCaller,
  MATTER_AGENT,
  outsideCaller,
  quarkCaller,
} from "../src/quark-host/callers.ts";
import { describeCall } from "../src/quark-host/described-calls.ts";
import { MainRequests, type OwnAgents } from "../src/quark-host/ports.ts";
import { QuarkLogs } from "../src/quark-host/quark-log.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { askingTools, readTools } from "../src/quark-host/quark-tools.ts";
import { quarksRunning, quarkToolsOf } from "../src/quark-host/quark-tools-of.ts";
import { Router } from "../src/quark-host/router.ts";
import { Tasks } from "../src/quark-host/tasks.ts";
import { linkKit } from "../src/sdk/build/links.ts";
import { buildQuarkPackage } from "../src/sdk/build/quark-build.ts";
import { KIT } from "../src/sdk/kit-version.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { codedFailureIn } from "../src/sdk/mcp-results.ts";
import { runQuark, startQuark } from "../src/testing/index.ts";
import { testEndpoint } from "./endpoint-on.ts";
import { testHost } from "./host-fixture.ts";
import { outsideSession } from "./outside-session.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function buildOwner(root: string) {
  const source = join(root, "source");
  await mkdir(join(source, "src"), { recursive: true });
  await mkdir(join(source, "ui"), { recursive: true });
  await writeFile(
    join(source, "quark.json"),
    JSON.stringify({
      id: "owner",
      title: "Owner",
      version: "1.0.0",
      kit: KIT,
      description: "Tests ownAgents tool visibility.",
    }),
  );
  await writeFile(join(source, "icon.svg"), "<svg/>");
  await writeFile(
    join(source, "ui", "views.ts"),
    `import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";
const Result = Schema.Struct({ text: Schema.String });
export const views = defineViews({
  notice: { title: "Public card", card: { input: Schema.Struct({}), result: Result } },
  report: { title: "Secret card", card: { input: Schema.Struct({}), result: Result } },
});`,
  );
  await writeFile(
    join(source, "ui", "index.tsx"),
    `import { defineUi } from "@matter/sdk/window";
import { views } from "./views.ts";
export default defineUi({
  views,
  components: {
    notice: ({ result }) => <p>{result.text}</p>,
    report: ({ result }) => <p>{result.text}</p>,
  },
});`,
  );
  await writeFile(
    join(source, "src", "index.ts"),
    `import { defineService } from "@matter/sdk";
import { Agents, Call, defineQuark, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { views } from "../ui/views.ts";
const Result = Schema.Struct({ text: Schema.String });
const Desk = defineService("desk", {
  ping: {
    output: Result,
    tool: { title: "Ping", description: "Public ping.", read: true, card: views.notice },
  },
  internalReport: {
    output: Result,
    tool: {
      title: "Submit internal report",
      description: "Only agents opened by Owner may call this.",
      read: true,
      ownAgents: true,
      describes: true,
      card: views.report,
    },
  },
  internalConfirm: {
    output: Schema.String,
    tool: {
      title: "Confirm internal step",
      description: "Asks the person on each own-agent call.",
      asks: true,
      ownAgents: true,
    },
  },
});
export default defineQuark({
  services: [Desk],
  start: Effect.succeed([
    implement(
      Desk,
      {
        ping: () => Effect.succeed({ text: "pong" }),
        internalReport: Effect.fn(function* () {
          const call = yield* Call;
          return { text: \`report:\${call.ownAgent ?? "none"}\` };
        }),
        internalConfirm: () => Effect.succeed("confirmed"),
      },
      {
        describe: {
          internalReport: () => Effect.succeed("Submit Owner's internal report"),
        },
      },
    ),
  ]),
});`,
  );
  const output = join(root, "built");
  await Effect.runPromise(linkKit(source, resolve("node_modules")));
  await Effect.runPromise(buildQuarkPackage({ directory: source, output, typeCheck: false }));
  return output;
}

async function mcpPost(
  url: string,
  token: string,
  method: string,
  params: unknown,
  headers: Record<string, string> = {},
) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return (await response.json()) as {
    result?: {
      tools?: { name: string }[];
      resources?: { uri: string; name: string }[];
      contents?: { uri: string; mimeType: string; text: string }[];
      content?: { type: string; text: string }[];
      isError?: boolean;
    };
    error?: { code: number; message: string };
  };
}

const jsonText = (result: { content?: { type: string; text: string }[] } | undefined) =>
  JSON.parse(result?.content?.[0]?.text ?? "{}") as Record<string, unknown>;

test("ownAgents tools are visible and callable only to that quark's own agents and their helpers across all four paths", async () => {
  const root = await tempFolder("own-agents-tools");
  const home = join(root, "home");
  const builtDir = await buildOwner(root);
  const manifest = await Effect.runPromise(readManifest(builtDir));
  const installed: InstalledQuark[] = [
    {
      installation: "owner-inst",
      revision: "rev-1",
      enabled: true,
      directory: builtDir,
      source: { kind: "folder", path: join(root, "source") },
      manifest,
    },
  ];
  expect(manifest.operations.find((op) => op.member === "ping")?.ownAgents).toBeUndefined();
  expect(manifest.operations.find((op) => op.member === "internalReport")?.ownAgents).toBe(true);
  expect(manifest.operations.find((op) => op.member === "internalConfirm")?.ownAgents).toBe(true);

  const host = testHost(installed, home, {
    describeAgent: async ({ installation, key }) => ({
      record: `${installation}/${key}/life`,
      quark: { id: installation === "owner-inst" ? "owner" : "other", title: installation },
      name: `Agent ${key}`,
    }),
  });
  cleanups.push(() => host.dispose());
  await host.start();

  // Engine read/asking gates still recognize ownAgents tools for the owning quark's own agents.
  expect(readTools(host.state.quarks)).toContain("matter_owner_internal_report");
  expect(askingTools(host.state.quarks)).toContain("matter_owner_internal_confirm");

  const ep = await testEndpoint(host, home, { matter: true });
  cleanups.push(() => ep.close());

  const outsideHeaders = await outsideSession(ep.url, ep.token);
  const ownToken = ep.issueAgentToken({ installation: "owner-inst", key: "worker" });
  const otherQuarkToken = ep.issueAgentToken({ installation: "other-inst", key: "worker" });
  const ownHelperToken = ep.issueHelperToken({
    kind: "helper",
    parent: {
      kind: "quark",
      installation: "owner-inst",
      key: "worker",
      record: "owner-inst/worker/life",
    },
    helper: "helper-own-1",
  });
  const computerHelperToken = ep.issueHelperToken(
    {
      kind: "helper",
      parent: { kind: "computer", device: "dev-1", tree: "tree-1" },
      helper: "helper-remote-1",
    },
    "Mac",
  );

  const callers: {
    label: string;
    token: string;
    headers?: Record<string, string>;
    allowed: boolean;
  }[] = [
    { label: "own agent", token: ownToken, allowed: true },
    { label: "helper of own agent", token: ownHelperToken, allowed: true },
    { label: "Matter's agent", token: ep.agentToken, allowed: false },
    { label: "another quark's agent", token: otherQuarkToken, allowed: false },
    { label: "outside agent", token: ep.token, headers: outsideHeaders, allowed: false },
    { label: "helper of paired computer", token: computerHelperToken, allowed: false },
  ];

  for (const { label, token, headers, allowed } of callers) {
    // 1. tools/list
    const listed = await mcpPost(ep.url, token, "tools/list", {}, headers);
    const toolNames = (listed.result?.tools ?? []).map((t) => t.name);
    expect(toolNames, `${label}: tools/list ping`).toContain("matter_owner_ping");
    expect(
      toolNames.includes("matter_owner_internal_report"),
      `${label}: tools/list ownAgents`,
    ).toBe(allowed);

    // 2. tools/call
    const called = await mcpPost(
      ep.url,
      token,
      "tools/call",
      { name: "matter_owner_internal_report", arguments: {} },
      headers,
    );
    if (allowed) {
      expect(jsonText(called.result), `${label}: tools/call`).toEqual({ text: "report:worker" });
    } else {
      expect(codedFailureIn(called.result as never)?.code, `${label}: tools/call`).toBe(
        "UNKNOWN_OPERATION",
      );
    }

    // 2b. resources/list & resources/read (cards follow tool visibility)
    const resources = await mcpPost(ep.url, token, "resources/list", {}, headers);
    const uris = (resources.result?.resources ?? []).map((r) => r.uri);
    expect(uris, `${label}: resources/list notice`).toContain("ui://matter/owner/notice");
    expect(uris.includes("ui://matter/owner/report"), `${label}: resources/list report`).toBe(
      allowed,
    );
    const secretRead = await mcpPost(
      ep.url,
      token,
      "resources/read",
      { uri: "ui://matter/owner/report" },
      headers,
    );
    if (allowed) {
      expect(secretRead.result?.contents?.[0]?.uri, `${label}: resources/read`).toBe(
        "ui://matter/owner/report",
      );
    } else {
      const unknownRead = await mcpPost(
        ep.url,
        token,
        "resources/read",
        { uri: "ui://matter/owner/missing" },
        headers,
      );
      expect(secretRead.error?.code, `${label}: resources/read error code`).toBe(
        unknownRead.error?.code,
      );
      expect(secretRead.error?.message, `${label}: resources/read error message`).toContain(
        "No running quark's card is ui://matter/owner/report",
      );
    }

    // 3a. matter_quark_operations (list all)
    const opsList = await mcpPost(
      ep.url,
      token,
      "tools/call",
      { name: MATTER_TOOLS.quarkOperations, arguments: { quark: "owner" } },
      headers,
    );
    const opNames = ((jsonText(opsList.result).operations as { name: string }[]) ?? []).map(
      (o) => o.name,
    );
    expect(opNames, `${label}: matter_quark_operations ping`).toContain("ping");
    expect(opNames.includes("internal_report"), `${label}: matter_quark_operations ownAgents`).toBe(
      allowed,
    );

    // 3b. matter_quark_operations (single)
    const opsOne = await mcpPost(
      ep.url,
      token,
      "tools/call",
      {
        name: MATTER_TOOLS.quarkOperations,
        arguments: { quark: "owner", operation: "internal_report" },
      },
      headers,
    );
    if (allowed) {
      expect(
        ((jsonText(opsOne.result).operations as { name: string }[]) ?? []).map((o) => o.name),
        `${label}: matter_quark_operations one`,
      ).toEqual(["internal_report"]);
    } else {
      expect(
        codedFailureIn(opsOne.result as never)?.code,
        `${label}: matter_quark_operations one`,
      ).toBe("UNKNOWN_OPERATION");
      // Querying by member name does not leak its tool name in `meant`.
      const byMember = await mcpPost(
        ep.url,
        token,
        "tools/call",
        {
          name: MATTER_TOOLS.quarkOperations,
          arguments: { quark: "owner", operation: "internalReport" },
        },
        headers,
      );
      const failure = codedFailureIn(byMember.result as never);
      expect(failure?.code, `${label}: matter_quark_operations byMember`).toBe("UNKNOWN_OPERATION");
      expect(failure?.guidance, `${label}: no meant leak`).not.toContain("internal_report");
    }

    // 4. matter_quark_call
    const qCall = await mcpPost(
      ep.url,
      token,
      "tools/call",
      {
        name: MATTER_TOOLS.quarkCall,
        arguments: { quark: "owner", operation: "internal_report", input: {} },
      },
      headers,
    );
    if (allowed) {
      expect(jsonText(qCall.result), `${label}: matter_quark_call`).toEqual({
        text: "report:worker",
      });
    } else {
      expect(codedFailureIn(qCall.result as never)?.code, `${label}: matter_quark_call`).toBe(
        "UNKNOWN_OPERATION",
      );
    }
  }

  // Describing path enforces ownAgents visibility and skips local describers when `on` is set.
  const describeContext = await host.runtime.runPromise(
    Effect.context<QuarkStates | Router | QuarkLogs>(),
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      const describe = describeCall(
        Context.get(describeContext, QuarkStates),
        Context.get(describeContext, Router),
        Context.get(describeContext, QuarkLogs),
      );
      const own = quarkCaller(
        { installation: "owner-inst", key: "worker" },
        "owner-inst/worker/life",
      );
      const other = quarkCaller(
        { installation: "other-inst", key: "worker" },
        "other-inst/worker/life",
      );
      const viaQuarkCall = JSON.stringify({
        quark: "owner",
        operation: "internal_report",
        input: {},
      });
      const viaRemote = JSON.stringify({
        quark: "owner",
        operation: "internal_report",
        input: {},
        on: "Mac",
      });

      expect(
        yield* describe("matter_owner_internal_report", "{}", Effect.succeed(Option.some(own))),
      ).toBe("Submit Owner's internal report");
      expect(
        yield* describe(MATTER_TOOLS.quarkCall, viaQuarkCall, Effect.succeed(Option.some(own))),
      ).toBe("Submit Owner's internal report");
      expect(
        yield* describe(MATTER_TOOLS.quarkCall, viaRemote, Effect.succeed(Option.some(own))),
      ).toBeUndefined();

      for (const blocked of [MATTER_AGENT, other, outsideCaller("s1")]) {
        expect(
          yield* describe(
            "matter_owner_internal_report",
            "{}",
            Effect.succeed(Option.some(blocked)),
          ),
        ).toBeUndefined();
        expect(
          yield* describe(
            MATTER_TOOLS.quarkCall,
            viaQuarkCall,
            Effect.succeed(Option.some(blocked)),
          ),
        ).toBeUndefined();
      }
    }),
  );

  // Paired computer direct caller (`ComputerCaller`, as `ComputerAgents` runs `quarkToolsOf`).
  const computerCaller: ComputerCaller = { kind: "computer", device: "dev-1", name: "Mac" };
  const hostContext = await host.runtime.runPromise(
    Effect.context<AgentTools | QuarkStates | QuarkLogs>(),
  );
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const scope = yield* Effect.scope;
        const tools = Context.get(hostContext, AgentTools);
        const states = Context.get(hostContext, QuarkStates);
        const tasksCtx = yield* Layer.build(Tasks.layer);
        const context = Context.mergeAll(
          hostContext,
          host.ports,
          tasksCtx,
          Context.make(MainRequests, MainRequests.of({} as never)),
        );
        const qTools = quarkToolsOf({
          tools,
          running: quarksRunning(states),
          identity: false,
          call: { caller: computerCaller, engineCall: undefined, scope },
          context: context as Context.Context<
            AgentTools | MainRequests | Tasks | OwnAgents | QuarkLogs
          >,
        });
        const listedOps = yield* qTools.list("owner");
        expect(listedOps.map((o) => o.name)).toContain("ping");
        expect(listedOps.map((o) => o.name)).not.toContain("internal_report");
        const oneFailure = yield* Effect.flip(qTools.one("owner", "internal_report"));
        expect(oneFailure.code).toBe("UNKNOWN_OPERATION");
        const callResult = yield* qTools.call("owner", "internal_report", {});
        expect(codedFailureIn(callResult)?.code).toBe("UNKNOWN_OPERATION");
      }),
    ),
  );
});

const RunnerDesk = defineService("desk", {
  ping: {
    output: Schema.String,
    tool: { title: "Ping", description: "Public ping.", read: true },
  },
  internalReport: {
    output: Schema.String,
    tool: {
      title: "Submit internal report",
      description: "Only own agents may call this.",
      read: true,
      ownAgents: true,
      describes: true,
    },
  },
});

test("startQuark enforces ownAgents on agent vs ownAgent for tools, call, mcp, and describe", async () => {
  const definition = defineQuark({
    services: [RunnerDesk],
    start: Effect.succeed([
      implement(
        RunnerDesk,
        {
          ping: () => Effect.succeed("pong"),
          internalReport: Effect.fn(function* () {
            const call = yield* Call;
            return `report:${call.ownAgent ?? "none"}`;
          }),
        },
        {
          describe: {
            internalReport: () => Effect.succeed("Submit internal report"),
          },
        },
      ),
    ]),
  });
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const quark = yield* startQuark(definition);
        // quark.agent does not see, call, mcp, or describe ownAgents tools.
        const agentTools = (yield* quark.agent.tools).map((t) => t.name);
        expect(agentTools).toContain("matter_quark_ping");
        expect(agentTools).not.toContain("matter_quark_internal_report");
        expect(yield* quark.agent.call(RunnerDesk.ping)).toBe("pong");
        expect((yield* Effect.flip(quark.agent.call(RunnerDesk.internalReport)))._tag).toBe(
          "UNKNOWN_OPERATION",
        );
        expect(codedFailureIn(yield* quark.agent.mcp("matter_quark_internal_report"))?.code).toBe(
          "UNKNOWN_OPERATION",
        );
        expect(yield* quark.agent.describe(RunnerDesk.internalReport)).toBeUndefined();

        // quark.ownAgent sees, calls, mcps, and describes ownAgents tools.
        const ownTools = (yield* quark.ownAgent("worker").tools).map((t) => t.name);
        expect(ownTools).toContain("matter_quark_ping");
        expect(ownTools).toContain("matter_quark_internal_report");
        expect(yield* quark.ownAgent("worker").call(RunnerDesk.internalReport)).toBe(
          "report:worker",
        );
        const ownMcp = yield* quark.ownAgent("worker").mcp("matter_quark_internal_report");
        expect(ownMcp.content[0]).toEqual({ type: "text", text: "report:worker" });
        expect(yield* quark.ownAgent("worker").describe(RunnerDesk.internalReport)).toBe(
          "Submit internal report",
        );
      }),
    ),
  );
});

test("runQuark enforces ownAgents on agent vs ownAgent for tools, call, mcp, and describe", async () => {
  const root = await tempFolder("run-quark-own-agents");
  const folder = join(root, "hosted");
  await mkdir(join(folder, "src"), { recursive: true });
  await writeFile(
    join(folder, "quark.json"),
    JSON.stringify({
      id: "hosted",
      title: "Hosted",
      version: "1.0.0",
      kit: KIT,
      description: "Tests ownAgents under runQuark.",
    }),
  );
  await writeFile(join(folder, "icon.svg"), "<svg/>");
  await writeFile(
    join(folder, "src", "index.ts"),
    `import { defineService } from "@matter/sdk";
import { Agents, Call, defineQuark, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
const Desk = defineService("desk", {
  ping: {
    output: Schema.String,
    tool: { title: "Ping", description: "Public ping.", read: true },
  },
  internalReport: {
    output: Schema.String,
    tool: {
      title: "Submit internal report",
      description: "Only own agents may call this.",
      read: true,
      ownAgents: true,
      describes: true,
    },
  },
});
export default defineQuark({
  services: [Desk],
  start: Effect.gen(function* () {
    const agents = yield* Agents;
    yield* agents.open({ key: "worker", name: "Worker", folder: ${JSON.stringify(folder)} });
    return [
      implement(
        Desk,
        {
          ping: () => Effect.succeed("pong"),
          internalReport: Effect.fn(function* () {
            const call = yield* Call;
            return \`report:\${call.ownAgent ?? "none"}\`;
          }),
        },
        {
          describe: {
            internalReport: () => Effect.succeed("Submit hosted internal report"),
          },
        },
      ),
    ];
  }),
});`,
  );
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const quark = yield* runQuark({ folder });
        // quark.tools and quark.agent.tools omit ownAgents tools.
        const outsideTools = (yield* quark.tools).map((t) => t.name);
        const agentTools = (yield* quark.agent.tools).map((t) => t.name);
        expect(outsideTools).toContain("matter_hosted_ping");
        expect(outsideTools).not.toContain("matter_hosted_internal_report");
        expect(agentTools).toEqual(outsideTools);
        expect(yield* quark.agent.call(RunnerDesk.ping)).toBe("pong");
        expect((yield* Effect.flip(quark.agent.call(RunnerDesk.internalReport)))._tag).toBe(
          "UNKNOWN_OPERATION",
        );
        expect(codedFailureIn(yield* quark.agent.mcp("matter_hosted_internal_report"))?.code).toBe(
          "UNKNOWN_OPERATION",
        );
        expect(yield* quark.agent.describe(RunnerDesk.internalReport)).toBeUndefined();

        // quark.ownAgent("worker") lists, calls, mcps, and describes the ownAgents tool.
        const ownTools = (yield* quark.ownAgent("worker").tools).map((t) => t.name);
        expect(ownTools).toContain("matter_hosted_ping");
        expect(ownTools).toContain("matter_hosted_internal_report");
        expect(yield* quark.ownAgent("worker").call(RunnerDesk.internalReport)).toBe(
          "report:worker",
        );
        const ownMcp = yield* quark.ownAgent("worker").mcp("matter_hosted_internal_report");
        expect(ownMcp.content[0]).toEqual({ type: "text", text: "report:worker" });
        expect(yield* quark.ownAgent("worker").describe(RunnerDesk.internalReport)).toBe(
          "Submit hosted internal report",
        );
      }),
    ),
  );
});
