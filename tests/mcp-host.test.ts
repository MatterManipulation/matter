import { chmod, readFile } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { it } from "@effect/vitest";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import * as Effect from "effect/Effect";
import { expect } from "vitest";
import type { MatterState } from "../src/sdk/contracts.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { type TestEndpoint, testEndpoint } from "./endpoint-on.ts";
import { fixture, sourceMcpTools } from "./fixture.ts";
import type { QuarkHost } from "./host-fixture.ts";
import { testHost } from "./host-fixture.ts";
import { outsideSession } from "./outside-session.ts";
import { tempFolder } from "./temp-folder.ts";

it.live("installed method tools retain annotations and their answers through Matter", () =>
  Effect.promise(async () => {
    const root = await tempFolder("mcp");
    const result = {
      content: [
        { type: "text", text: '{"ok":false,"code":"DECLINED","userNote":"Later"}' },
        { type: "image", data: "eA==", mimeType: "image/png" },
      ],
    };
    const annotations = { openWorldHint: false };
    let host: QuarkHost | undefined;
    let endpoint: TestEndpoint | undefined;
    try {
      const installed = await fixture(root, { mcp: { effect: "write", result, annotations } });
      host = testHost(installed.installed, installed.home);
      await host.start();
      expect(host.state.quarks[0]?.status).toBe("ready");
      endpoint = await testEndpoint(host, installed.home);
      const token = (await readFile(join(installed.home, "mcp-token"), "utf8")).trim();
      const session = await outsideSession(endpoint.url, token);
      async function rpc(method: string, params?: unknown) {
        const response = await fetch(endpoint?.url ?? "", {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            ...session,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        });
        expect(response.status).toBe(200);
        return (await response.json()).result;
      }
      expect(JSON.stringify((await rpc("tools/list")).tools)).toMatchSnapshot(
        "fixture tool catalog bytes",
      );
      expect((await rpc("tools/list")).tools[0].annotations).toEqual({
        readOnlyHint: true,
        openWorldHint: false,
      });
      expect(
        JSON.stringify(await rpc("tools/call", { name: "matter_fixture_get", arguments: {} })),
      ).toMatchSnapshot("fixture result bytes");
      expect(
        JSON.parse(
          (await rpc("tools/call", { name: "matter_fixture_get", arguments: {} })).content[0].text,
        ),
      ).toEqual(result);
    } finally {
      await endpoint?.close();
      await host?.dispose();
    }
  }),
);

it.live("the HTTP catalog keeps each tool's schema and public metadata through installation", () =>
  Effect.promise(async () => {
    const root = await tempFolder("catalog-parity");
    let host: QuarkHost | undefined;
    let endpoint: TestEndpoint | undefined;
    try {
      const tools = (await sourceMcpTools()) as Tool[];
      const installed = await fixture(root, { operationDefinitions: tools });
      host = testHost(installed.installed, installed.home);
      await host.start();
      expect(host.state.quarks[0]?.status, host.state.quarks[0]?.error).toBe("ready");
      endpoint = await testEndpoint(host, installed.home);
      const token = (await readFile(join(installed.home, "mcp-token"), "utf8")).trim();
      const response = await fetch(endpoint.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          ...(await outsideSession(endpoint.url, token)),
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(response.status).toBe(200);
      const catalog: Tool[] = (await response.json()).result.tools;
      expect(catalog.map(({ name }) => name).sort()).toEqual(tools.map(({ name }) => name));
      for (const source of tools) {
        const listed = catalog.find(({ name }) => name === source.name);
        expect(listed).toMatchObject({
          name: source.name,
          title: source.title,
          description: source.description,
          inputSchema: source.inputSchema,
        });
        // A host's task or refusal may answer instead of the quark.
        expect(listed).not.toHaveProperty("outputSchema");
        expect(listed).not.toHaveProperty("execution");
        expect(listed?._meta ?? {}).not.toHaveProperty("matter/permission");
        expect(listed?._meta ?? {}).not.toHaveProperty("matter/card");
        if (source.annotations?.readOnlyHint)
          expect(listed?.annotations).not.toHaveProperty("destructiveHint");
      }
    } finally {
      await endpoint?.close();
      await host?.dispose();
    }
  }),
);

it.live("closing the endpoint ends a tool call still running, which hears it", () =>
  Effect.promise(async () => {
    const home = await tempFolder("endpoint-shutdown");
    const asked = Promise.withResolvers<void>();
    const ended = Promise.withResolvers<unknown>();
    // Matter's window never answers: only the call's own signal ends the request of it.
    const windows = (_request: unknown, signal: AbortSignal) => {
      asked.resolve();
      return new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => {
          ended.resolve(signal.reason);
          reject(signal.reason);
        }),
      );
    };
    const state: MatterState = {
      hostStatus: "ready",
      quarks: [],
      permissions: { installations: {}, seeWindows: true },
    };
    const endpoint = await testEndpoint(undefined, home, {
      matter: true,
      state,
      main: { windows },
    });
    try {
      const session = await outsideSession(endpoint.url, endpoint.token);
      const answer = fetch(endpoint.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${endpoint.token}`,
          ...session,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: MATTER_TOOLS.windows, arguments: {} },
        }),
      }).then(
        () => "answered",
        () => "dropped",
      );
      await asked.promise;
      await endpoint.close();
      expect(await ended.promise).toBeInstanceOf(Error);
      expect(await answer).toBe("dropped");
      await expect(fetch(endpoint.url)).rejects.toThrow();
    } finally {
      await endpoint.close();
    }
  }),
);

// Windows keeps no such folder permission; the rule is the same code there.
it.live.skipIf(process.platform === "win32")(
  "an endpoint whose address can't be written listens no longer",
  () =>
    Effect.promise(async () => {
      const home = await tempFolder("endpoint-unwritten");
      const first = await testEndpoint(undefined, home);
      await first.close();
      // The token and the last address read; nothing new can be written beside them.
      await chmod(home, 0o500);
      try {
        await expect(testEndpoint(undefined, home)).rejects.toMatchObject({
          code: "HOME_FILE_WRITE_FAILED",
        });
        // It took the port the file names, and gave it back.
        await expect(fetch(first.url)).rejects.toThrow();
      } finally {
        await chmod(home, 0o700);
      }
    }),
);

/** Matter's endpoint with one tool that never answers: only its call's own
 * signal ends a request of it. `asked` counts the calls that reached it,
 * `cancelled` those whose signal ended them. */
async function neverAnswering(name: string) {
  const home = await tempFolder(name);
  const seen = { asked: 0, cancelled: 0 };
  const waiting: { at: number; reached: () => void }[] = [];
  /** Resolves once `count` calls have reached the tool. */
  const asked = (count: number) =>
    new Promise<void>((reached) => {
      if (seen.asked >= count) reached();
      else waiting.push({ at: count, reached });
    });
  const windows = (_request: unknown, signal: AbortSignal) => {
    seen.asked += 1;
    for (const each of waiting) if (each.at <= seen.asked) each.reached();
    return new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => {
        seen.cancelled += 1;
        reject(signal.reason);
      }),
    );
  };
  const state: MatterState = {
    hostStatus: "ready",
    quarks: [],
    permissions: { installations: {}, seeWindows: true },
  };
  const endpoint = await testEndpoint(undefined, home, { matter: true, state, main: { windows } });
  const send = (token: string, session: Record<string, string>, message: object) =>
    fetch(endpoint.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        ...session,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...message }),
    });
  /** The never-answered call `id` of one caller, and its cancellation. */
  const call = (token: string, session: Record<string, string>, id: number) =>
    send(token, session, {
      id,
      method: "tools/call",
      params: { name: MATTER_TOOLS.windows, arguments: {} },
    }).then((response) => response.json());
  const cancel = (token: string, session: Record<string, string>, requestId: number) =>
    send(token, session, { method: "notifications/cancelled", params: { requestId } });
  return { endpoint, seen, asked, call, cancel };
}

it.live(
  "a client's cancellation, which comes as a request of its own, ends the call it names and no other caller's of that number",
  () =>
    Effect.promise(async () => {
      const { endpoint, seen, asked, call, cancel } = await neverAnswering("endpoint-cancel");
      try {
        const first = await outsideSession(endpoint.url, endpoint.token);
        const second = await outsideSession(endpoint.url, endpoint.token);
        const quarkAgent = endpoint.issueAgentToken({ installation: "inst-a", key: "builder" });
        // Matter's agent and a quark's send no session: their tokens alone tell them apart.
        const ofMatter = call(endpoint.agentToken, {}, 7);
        await asked(1);
        await cancel(quarkAgent, {}, 7);
        await cancel(endpoint.token, first, 7);
        expect(seen.cancelled).toBe(0);
        expect((await cancel(endpoint.agentToken, {}, 7)).status).toBe(202);
        expect(seen.cancelled).toBe(1);
        // The cancelled call is over: its request is answered, whatever with.
        await ofMatter;
        // Two clients outside hold the one token: their sessions tell them apart.
        const ofFirst = call(endpoint.token, first, 7);
        await asked(2);
        await cancel(endpoint.token, second, 7);
        await cancel(endpoint.agentToken, {}, 7);
        expect(seen.cancelled).toBe(1);
        expect((await cancel(endpoint.token, first, 7)).status).toBe(202);
        expect(seen.cancelled).toBe(2);
        await ofFirst;
        // Two clients of one of Matter's own agents (a subagent's, say) number their
        // calls alike: each connected for itself, and its session tells them apart.
        const one = await outsideSession(endpoint.url, endpoint.agentToken);
        const other = await outsideSession(endpoint.url, endpoint.agentToken);
        const ofOne = call(endpoint.agentToken, one, 7);
        const ofOther = call(endpoint.agentToken, other, 7);
        await asked(4);
        await cancel(endpoint.agentToken, one, 7);
        await ofOne;
        expect(seen.cancelled).toBe(3);
        await cancel(endpoint.agentToken, other, 7);
        await ofOther;
        expect(seen.cancelled).toBe(4);
      } finally {
        await endpoint.close();
      }
    }),
);

it.live(
  "a cancellation is heard while Matter is busy with as many calls as it runs at once, and ends the one it names",
  () =>
    Effect.promise(async () => {
      const { endpoint, seen, asked, call, cancel } = await neverAnswering("endpoint-cancel-busy");
      try {
        const session = await outsideSession(endpoint.url, endpoint.token);
        const AT_ONCE = 16;
        const answered: number[] = [];
        const running = Array.from({ length: AT_ONCE }, (_, index) =>
          call(endpoint.token, session, index + 1).then(
            () => answered.push(index + 1),
            () => undefined,
          ),
        );
        await asked(AT_ONCE);
        // Full: one more call is told nothing ran.
        expect(JSON.stringify(await call(endpoint.token, session, 99))).toContain("MATTER_BUSY");
        expect((await cancel(endpoint.token, session, 3)).status).toBe(202);
        await running[2];
        expect(seen.cancelled).toBe(1);
        expect(answered).toEqual([3]);
      } finally {
        await endpoint.close();
      }
    }),
);

it.live("a token revoked while its request's body is still arriving opens nothing", () =>
  Effect.promise(async () => {
    const home = await tempFolder("endpoint-revoked");
    let ran = false;
    const windows = async () => {
      ran = true;
      return { ok: true, windows: [], layout: { name: "tiles", placements: [] } };
    };
    const state: MatterState = {
      hostStatus: "ready",
      quarks: [],
      permissions: { installations: {}, seeWindows: true },
    };
    const endpoint = await testEndpoint(undefined, home, {
      matter: true,
      state,
      main: { windows },
    });
    try {
      const token = endpoint.issueAgentToken({ installation: "inst-a", key: "builder" });
      const body = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: MATTER_TOOLS.windows, arguments: {} },
      });
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const sent = request(endpoint.url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "content-length": Buffer.byteLength(body),
            // The endpoint has read the headers, and who they say calls, once it says to go on.
            expect: "100-continue",
          },
        });
        sent.on("continue", () => {
          endpoint.revokeAgentTokens("inst-a");
          sent.end(body);
        });
        sent.on("response", (response) => {
          response.resume();
          resolve(response.statusCode);
        });
        sent.on("error", reject);
      });
      expect(status).toBe(403);
      expect(ran).toBe(false);
    } finally {
      await endpoint.close();
    }
  }),
);
