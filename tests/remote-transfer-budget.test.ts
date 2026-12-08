// Wire-transfer and round-trip regression guard for machine-to-machine and
// phone connections over Matter's real door HTTP + WebSocket
// (`perMessageDeflate: true`) transport. Uses 100% synthetic, deterministic
// fixtures calibrated to heavy real-world quark-fleet and conversation sizes.
import { mkdir, writeFile } from "node:fs/promises";
import { createServer as createHttpServer, request as httpRequest, type Server } from "node:http";
import { type AddressInfo, createConnection, createServer as createTcpServer } from "node:net";
import { dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { afterAll, expect, onTestFinished, test } from "vitest";
import { encodeValue } from "../src/contract/codec.ts";
import { COMPUTER_PATH, COMPUTER_TICKET_PATH } from "../src/contract/computer-paths.ts";
import { doorClient } from "../src/contract/door-client.ts";
import { written } from "../src/contract/frames.ts";
import { holdSocket } from "../src/contract/start.ts";
import { Devices } from "../src/door/devices.ts";
import { sessionCookieName } from "../src/door/session.ts";
import { ThisComputer } from "../src/home/computer.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { startHome } from "../src/home/home-format.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import type { MatterState, QuarkDescriptor, QuarkManifest } from "../src/sdk/contracts.ts";
import { KIT } from "../src/sdk/kit-version.ts";
import { shellRoute, shellServing } from "../src/sdk/shell-hook.ts";
import { Computers } from "../src/server/computers.ts";
import { journalWindow, missedSince } from "../src/server/journal-window.ts";
import { WindowDoor } from "../src/server/window-door.ts";
import { wireMatterState } from "../src/server/wire-state.ts";
import { UpdateNotReady, Updates } from "../src/updates/updates.ts";
import { owners } from "./main-owners.ts";
import { CODE } from "./pairing-fixture.ts";
import { fakeTailscale, NAME, tailscaleIn } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

const REMOTE_ID = "11111111-1111-4111-8111-111111111111";
const CLIENT_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_ID = "33333333-3333-4333-8333-333333333333";
const REMOTE_NAME = "studio";
const REMOTE_HOST = `${NAME}:${ADDRESS_PORT}`;
const REMOTE_ORIGIN = `https://${REMOTE_HOST}`;
const OTHER_ORIGIN = `https://other.example.ts.net:${ADDRESS_PORT}`;

/** Hard CI budgets calibrated against the 15-quark synthetic fleet (~1.7 MB
 * raw manifests) and 15-turn heavy synthetic journal (~185 KB window). */
const BUDGET = {
  /** Machine-to-machine `Computers.ticket()` must complete in 1 HTTP round trip. */
  handshakeHttpRequests: 1,
  /** Compressed HTTP handshake total (client -> server + server -> client). Measured: ~700 B. */
  handshakeWireBytes: 2_048,
  /** Initial WebSocket snapshot frame over TCP with `perMessageDeflate`. Measured: ~2.3 KiB. */
  connectSnapshotWireBytes: 6_144,
  /** `matter.state` reply over TCP with `perMessageDeflate`. Measured: ~2.8 KiB (was ~56 KiB). */
  stateReplyWireBytes: 4_608,
  /** `matter.state` decoded CBOR bytes (server-only schemas stripped). Measured: ~46 KiB (was ~1.7 MB). */
  stateReplyDecodedBytes: 65_536,
  /** Single `matter.subscribe` push over TCP with `perMessageDeflate`. Measured: ~2.4 KiB (was ~56 KiB). */
  singlePushWireBytes: 4_608,
  /** Single `matter.subscribe` push decoded CBOR bytes. Measured: ~46 KiB (was ~1.7 MB). */
  singlePushDecodedBytes: 65_536,
  /** Cold conversation window (`journalWindow`) encoded reply frame bytes. Measured: ~14 KiB (was ~187 KiB). */
  coldConversationReplyBytes: 32_768,
  /** Idle reconnect (`missedSince` with no missed entries) encoded reply frame bytes. Measured: ~60 B. */
  idleResumeReplyBytes: 128,
} as const;

type MetricKey = keyof typeof BUDGET;
type MetricUnit = "bytes" | "count";
const collectedMetrics: Partial<
  Record<MetricKey, { readonly value: number; readonly budget: number; readonly unit: MetricUnit }>
> = {};
const recordMetric = (key: MetricKey, value: number, unit: MetricUnit = "bytes") => {
  collectedMetrics[key] = { value, budget: BUDGET[key], unit };
};

afterAll(async () => {
  const reportPath = process.env.MATTER_TRANSFER_REPORT_PATH;
  if (!reportPath || Object.keys(collectedMetrics).length === 0) return;
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(
    reportPath,
    `${JSON.stringify({ version: 1, metrics: collectedMetrics }, null, 2)}\n`,
  );
});

/** Narrow client layer for `Computers` that never spawns `owners()` or alters `PATH`. */
function clientComputersLayer(home: string, port: number) {
  const updates = Layer.succeed(
    Updates,
    Updates.of({
      view: Effect.succeed({ version: "0.0.0-test", status: { kind: "upToDate" } }),
      views: Stream.empty,
      startedWell: Effect.void,
      checkNow: Effect.void,
      take: () => Effect.fail(new UpdateNotReady()),
      release: undefined,
      restartsInto: () => Effect.fail(new UpdateNotReady()),
      leaveTestBuilds: Effect.void,
    }),
  );
  return Computers.layerWith(() => new URL(`http://127.0.0.1:${port}`)).pipe(
    Layer.provideMerge(updates),
    Layer.provideMerge(ThisComputer.layer),
    Layer.provideMerge(Devices.layerWith(fakeTailscale())),
    Layer.provideMerge(HomeFiles.layer),
    Layer.provide(Home.layerTest(home)),
  );
}

/** Raw TCP byte-counting proxy so every byte measured is real post-compression wire traffic. */
interface WireProxy {
  readonly port: number;
  readonly totals: () => {
    readonly toClient: number;
    readonly toServer: number;
    readonly httpPaths: readonly string[];
    readonly wsExtensions: readonly string[];
  };
  readonly reset: () => void;
  readonly close: () => Promise<void>;
}

async function startWireProxy(targetPort: number): Promise<WireProxy> {
  let toClient = 0;
  let toServer = 0;
  const httpPaths: string[] = [];
  const wsExtensions: string[] = [];
  const sockets = new Set<import("node:net").Socket>();
  const server = createTcpServer((client) => {
    sockets.add(client);
    const upstream = createConnection({ host: "127.0.0.1", port: targetPort });
    sockets.add(upstream);
    let reqHead = "";
    let resHead = "";
    let reqUpgraded = false;
    let resUpgraded = false;
    client.on("data", (chunk) => {
      toServer += chunk.length;
      if (!reqUpgraded) {
        reqHead += chunk.toString("latin1");
        let split = reqHead.indexOf("\r\n\r\n");
        while (split !== -1) {
          const requestLine = reqHead.slice(0, reqHead.indexOf("\r\n"));
          const match = /^(GET|POST|PUT|DELETE|HEAD) (\S+) HTTP\//.exec(requestLine);
          if (match) httpPaths.push(`${match[1]} ${match[2]}`);
          if (/upgrade:\s*websocket/i.test(reqHead.slice(0, split))) {
            reqUpgraded = true;
            reqHead = "";
            break;
          }
          reqHead = reqHead.slice(split + 4);
          split = reqHead.indexOf("\r\n\r\n");
        }
      }
      upstream.write(chunk);
    });
    upstream.on("data", (chunk) => {
      toClient += chunk.length;
      if (!resUpgraded) {
        resHead += chunk.toString("latin1");
        let split = resHead.indexOf("\r\n\r\n");
        while (split !== -1) {
          const block = resHead.slice(0, split);
          if (/^HTTP\/1\.1 101 /i.test(block)) {
            const ext = /^sec-websocket-extensions:\s*(.+)$/im.exec(block);
            if (ext?.[1]) wsExtensions.push(ext[1].trim());
            resUpgraded = true;
            resHead = "";
            break;
          }
          resHead = resHead.slice(split + 4);
          split = resHead.indexOf("\r\n\r\n");
        }
      }
      client.write(chunk);
    });
    const tear = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on("error", tear);
    upstream.on("error", tear);
    client.on("close", () => {
      sockets.delete(client);
      upstream.end();
    });
    upstream.on("close", () => {
      sockets.delete(upstream);
      client.end();
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    totals: () => ({
      toClient,
      toServer,
      httpPaths: [...httpPaths],
      wsExtensions: [...wsExtensions],
    }),
    reset: () => {
      toClient = 0;
      toServer = 0;
      httpPaths.length = 0;
      wsExtensions.length = 0;
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

/** Builds a synthetic heavy quark fleet (15 quarks, ~1.7 MB raw manifests) mirroring
 * realistic installed `services` (including a `<id>.shell` hook on `quark-01`)
 * and `operations[].inputSchema` payloads. */
function syntheticHeavyQuarks(count = 15): QuarkDescriptor[] {
  const richSchema = (prefix: string) => ({
    type: "object" as const,
    properties: Object.fromEntries(
      Array.from({ length: 14 }, (_, field) => [
        `${prefix}_field_${field}`,
        {
          type: "string",
          description: `Synthetic schema description for ${prefix} field ${field} covering validation bounds and usage examples.`,
          enum: ["alpha", "beta", "gamma", "delta", "epsilon"],
        },
      ]),
    ),
    required: [`${prefix}_field_0`, `${prefix}_field_1`],
  });
  return Array.from({ length: count }, (_, index) => {
    const id = `quark-${String(index + 1).padStart(2, "0")}`;
    const services: NonNullable<QuarkManifest["services"]> = {
      [`${id}.primary`]: Object.fromEntries(
        Array.from({ length: 16 }, (_, method) => [
          `method_${method}`,
          { input: richSchema(`${id}_m${method}`), timeoutMs: 30_000 },
        ]),
      ),
      ...(index === 0
        ? {
            [shellRoute(id)]: {
              run: { input: richSchema(`${id}_shell_run`), timeoutMs: 30_000 },
            },
          }
        : {}),
    };
    const operations: QuarkManifest["operations"] = Array.from({ length: 12 }, (_, op) => ({
      name: `matter_${id}_op_${op}`,
      service: `${id}.primary`,
      member: `op_${op}`,
      effect: op % 2 === 0 ? ("read" as const) : ("write" as const),
      title: `Run operation ${op} on ${id}`,
      description: `Detailed synthetic description for operation ${op} on ${id} explaining parameters, edge cases, and expected side effects.`,
      inputSchema: richSchema(`${id}_op${op}`),
      outputSchema: richSchema(`${id}_out${op}`),
      annotations: { readOnlyHint: op % 2 === 0, openWorldHint: false },
      ...(op % 2 === 1 ? { permission: "write" } : {}),
      ...(op === 0 ? { card: "summary", picturesFor: "agent" as const } : {}),
    }));
    const manifest: QuarkManifest = {
      id,
      title: `Quark ${index + 1}`,
      version: "1.0.0",
      description: `Synthetic heavy quark ${index + 1} for transfer budget testing.`,
      kit: KIT,
      icon: "icon.svg",
      renderer: "ui.mjs",
      window: { width: 960, height: 680 },
      views: {
        main: { title: "Main", params: { type: "object" } },
      },
      cards: {
        summary: { title: "Summary" },
      },
      gluons: {
        item: { title: "Item", place: "main", param: "id" },
      },
      services,
      exports: {
        [`${id}.public`]: {
          "1": { read: "a".repeat(64) },
        },
      },
      optionalDependencies: {
        "other-quark": {
          "other-quark.api": { version: 1, members: { ping: "b".repeat(64) } },
        },
      },
      files: ["worker.mjs"],
      secrets: [{ key: "API_KEY", title: "API key", description: "Synthetic API key." }],
      operations,
      skills: [
        {
          name: "guide",
          description: `Synthetic skill description for ${id} explaining when an agent should load this skill.`,
        },
      ],
      permissions: [{ id: "write", title: `Allow ${id} writes` }],
      settingRows: [
        { key: "enabled", kind: "toggle", title: "Enable feature", help: "Synthetic toggle." },
      ],
      settingsPages: [{ id: "general", title: "General" }],
      guides: [{ title: "Getting started", body: "Synthetic guide body." }],
      commands: [{ key: "open", title: "Open", keys: ["Mod+K"] }],
      forks: true,
    };
    return {
      installation: `i-${id}`,
      revision: `rev-${index + 1}`,
      manifest,
      enabled: true,
      status: "ready" as const,
      run: index + 1,
      source: { kind: "folder" as const, path: `/synthetic/${id}` },
      rendererUrl: `/quarks/${id}/ui.mjs?revision=rev-${index + 1}`,
      iconUrl: `/quarks/${id}/icon.svg?revision=rev-${index + 1}`,
    };
  });
}

/** Builds a synthetic 15-turn conversation journal where ~90% of bytes are completed tool
 * inputs/outputs and thoughts, matching real heavy session proportions. */
function syntheticHeavyJournal(turns = 15) {
  const entries: AgentEntry[] = [];
  const places: Record<string, number> = {};
  const told: Record<string, number> = {};
  let place = 0;
  let seq = 0;
  const add = (entry: AgentEntry) => {
    entries.push(entry);
    places[entry.id] = place++;
    told[entry.id] = ++seq;
  };
  for (let turn = 0; turn < turns; turn++) {
    const turnId = `turn-${turn}`;
    const at = 1_700_000_000_000 + turn * 10_000;
    add({
      id: `user-${turn}`,
      kind: "message",
      from: { kind: "person" },
      text: `Please inspect module ${turn} and summarize the findings.`,
      at,
      delivery: { state: "accepted" },
    });
    add({ id: `start-${turn}`, kind: "start", turn: turnId, at: at + 1 });
    add({
      id: `thought-${turn}`,
      kind: "thought",
      turn: turnId,
      text: `Synthetic reasoning block for turn ${turn}: ${"considering files and dependencies; ".repeat(60)}`,
      at: at + 2,
    });
    for (let step = 0; step < 5; step++) {
      add({
        id: `tool-${turn}-${step}`,
        kind: "tool",
        turn: turnId,
        toolKind: "read",
        title: `Read synthetic file ${turn}-${step}.ts`,
        status: "completed",
        input: JSON.stringify({
          path: `/synthetic/src/mod-${turn}-${step}.ts`,
          start: 1,
          end: 250,
        }),
        output: `// Synthetic tool output for turn ${turn} step ${step}\n${"export const line = 'synthetic payload data for transfer budget';\n".repeat(45)}`,
        at: at + 10 + step,
      });
    }
    add({
      id: `agent-${turn}`,
      kind: "message",
      from: { kind: "agent", id: "matter", name: "Matter" },
      text: `Checked module ${turn} across 5 files; everything matches the invariant.`,
      at: at + 50,
      delivery: { state: "accepted" },
    });
    add({ id: turnId, kind: "turn", outcome: "completed", at: at + 60 });
  }
  return { entries, places, told, seq, feed: "synthetic-feed-1" };
}

test("wireMatterState strips server-only manifest bulk (>95% smaller) while preserving renderer and shell-hook fields", () => {
  const full: MatterState = {
    quarks: syntheticHeavyQuarks(15),
    permissions: { installations: {}, seeWindows: false },
    hostStatus: "ready",
  };
  const wired = wireMatterState(full);
  const rawBytes = encodeValue(full).byteLength;
  const wiredBytes = encodeValue(wired).byteLength;

  expect(rawBytes).toBeGreaterThan(1_000_000);
  expect(wiredBytes).toBeLessThanOrEqual(BUDGET.stateReplyDecodedBytes);
  expect(wiredBytes / rawBytes).toBeLessThan(0.05);

  const first = wired.quarks[0];
  const second = wired.quarks[1];
  expect(first).toBeDefined();
  expect(second).toBeDefined();
  if (!first || !second) return;

  // Shell service marker preserved (empty method map) so Run stays available on code blocks,
  // while all other services and schemas are stripped.
  expect(first.manifest.services).toEqual({ [shellRoute("quark-01")]: {} });
  expect(shellServing(wired.quarks)).toEqual({ kind: "one", quark: first });
  expect(second.manifest.services).toBeUndefined();

  // Server-only bulk stripped.
  expect(first.manifest.exports).toBeUndefined();
  expect(first.manifest.skills).toBeUndefined();
  expect(first.manifest.optionalDependencies).toBeUndefined();
  expect(first.manifest.files).toBeUndefined();
  expect(first.manifest.secrets).toBeUndefined();
  expect(first.manifest.operations[0]?.inputSchema).toEqual({ type: "object" });
  expect(first.manifest.operations[0]?.outputSchema).toBeUndefined();
  expect(first.manifest.operations[0]?.annotations).toBeUndefined();

  // Renderer-consumed fields preserved intact.
  expect(first.manifest.id).toBe("quark-01");
  expect(first.manifest.title).toBe("Quark 1");
  expect(first.manifest.window).toEqual({ width: 960, height: 680 });
  expect(first.manifest.views).toEqual({ main: { title: "Main", params: { type: "object" } } });
  expect(first.manifest.cards).toEqual({ summary: { title: "Summary" } });
  expect(first.manifest.gluons).toEqual({ item: { title: "Item", place: "main", param: "id" } });
  expect(first.manifest.permissions).toEqual([{ id: "write", title: "Allow quark-01 writes" }]);
  expect(first.manifest.settingRows).toHaveLength(1);
  expect(first.manifest.settingsPages).toEqual([{ id: "general", title: "General" }]);
  expect(first.manifest.guides).toHaveLength(1);
  expect(first.manifest.commands).toHaveLength(1);
  expect(first.manifest.forks).toBe(true);
  expect(first.manifest.operations[0]).toMatchObject({
    name: "matter_quark-01_op_0",
    title: "Run operation 0 on quark-01",
    effect: "read",
    card: "summary",
    picturesFor: "agent",
  });
  expect(first.manifest.operations[1]).toMatchObject({
    name: "matter_quark-01_op_1",
    effect: "write",
    permission: "write",
  });
});

test("journalWindow and missedSince bound cold conversation open and keep idle reconnects near-zero", () => {
  const journal = syntheticHeavyJournal(15);
  const coldWindow = journalWindow(journal.entries, journal.places);
  const coldReplyBytes = written({ type: "reply", id: 1, value: coldWindow }).byteLength;
  const untrimmedWindowBytes = written({
    type: "reply",
    id: 1,
    value: {
      entries: journal.entries.slice(-coldWindow.entries.length),
      start: coldWindow.start,
      older: coldWindow.older,
    },
  }).byteLength;
  const idleResume = missedSince(journal.entries, journal, {
    feed: journal.feed,
    seq: journal.seq,
  });
  const idleReplyBytes = written({ type: "reply", id: 2, value: idleResume }).byteLength;

  expect(coldWindow.entries.length).toBeGreaterThan(0);
  expect(coldWindow.entries.some((entry) => entry.kind === "message")).toBe(true);
  expect(coldWindow.trimmed?.length ?? 0).toBeGreaterThan(0);
  expect(coldReplyBytes / untrimmedWindowBytes).toBeLessThan(0.15);
  recordMetric("coldConversationReplyBytes", coldReplyBytes);
  recordMetric("idleResumeReplyBytes", idleReplyBytes);
  expect(coldReplyBytes).toBeLessThanOrEqual(BUDGET.coldConversationReplyBytes);
  expect(idleResume?.entries).toEqual([]);
  expect(idleReplyBytes).toBeLessThanOrEqual(BUDGET.idleResumeReplyBytes);
});

test("Computers.ticket completes in 1 HTTP round trip, falls back for legacy peers, caches outdated peers, and never lets a rejected peer poison another computer's cache", async () => {
  let replyMode: "current" | "legacy" | "outdated" | "wrong-id" = "current";
  const asked: string[] = [];
  const baseSaid = {
    id: REMOTE_ID,
    name: REMOTE_NAME,
    icon: "desktop",
    build: __MATTER_BUILD__,
    version: "0.0.0-test",
    release: false,
    platform: `${process.platform}-${process.arch}`,
    you: "device-on-studio",
  };
  const otherSaid = {
    ...baseSaid,
    id: OTHER_ID,
    name: "other",
    you: "device-on-other",
  };
  const server = await new Promise<Server>((listening) => {
    const made = createHttpServer((request, response) => {
      asked.push(`${request.method} ${request.url}`);
      request.resume();
      response.setHeader("content-type", "application/json");
      const isOther = request.headers.host?.startsWith("other.example.ts.net");
      if (isOther) {
        if (request.url === COMPUTER_TICKET_PATH && request.method === "POST")
          return response.end(JSON.stringify({ ticket: "t-other", computer: otherSaid }));
        if (request.url === COMPUTER_PATH && request.method === "GET")
          return response.end(JSON.stringify(otherSaid));
        return response.writeHead(404).end();
      }
      if (request.url === COMPUTER_TICKET_PATH && request.method === "POST") {
        if (replyMode === "legacy") return response.end(JSON.stringify({ ticket: "t-old" }));
        if (replyMode === "outdated")
          return response.end(
            JSON.stringify({ ticket: "t-out", computer: { ...baseSaid, build: "older-build" } }),
          );
        if (replyMode === "wrong-id")
          return response.end(
            JSON.stringify({
              ticket: "t-wrong",
              computer: { ...otherSaid, build: "poison-build", you: "poisoned-device" },
            }),
          );
        return response.end(JSON.stringify({ ticket: "t-fast", computer: baseSaid }));
      }
      if (request.url === COMPUTER_PATH && request.method === "GET") {
        return response.end(JSON.stringify(baseSaid));
      }
      response.writeHead(404).end();
    });
    made.listen(0, "127.0.0.1", () => listening(made));
  });
  onTestFinished(
    () =>
      new Promise<void>((closed) => {
        server.closeAllConnections();
        server.close(() => closed());
      }),
  );
  const { port } = server.address() as AddressInfo;
  const home = await tempFolder("budget-ticket");
  startHome(home);
  await writeFile(
    join(home, "computer.json"),
    JSON.stringify({ id: CLIENT_ID, name: "MacBook", icon: "laptop" }),
  );
  await writeFile(
    join(home, "computers.json"),
    JSON.stringify({
      computers: [
        {
          id: REMOTE_ID,
          name: REMOTE_NAME,
          icon: "desktop",
          origin: REMOTE_ORIGIN,
          session: "s".repeat(43),
        },
        {
          id: OTHER_ID,
          name: "other",
          icon: "desktop",
          origin: OTHER_ORIGIN,
          session: "o".repeat(43),
        },
      ],
    }),
  );
  const runtime = ManagedRuntime.make(clientComputersLayer(home, port));
  onTestFinished(() => runtime.dispose());

  // 1) Current peer: 1 HTTP RTT, populates `knownAs` with 0 extra HTTP requests.
  replyMode = "current";
  asked.length = 0;
  const fast = await runtime.runPromise(Computers.use((computers) => computers.ticket(REMOTE_ID)));
  expect(fast.ticket).toBe("t-fast");
  expect(asked).toEqual([`POST ${COMPUTER_TICKET_PATH}`]);
  expect(await runtime.runPromise(Computers.use((computers) => computers.knownAs(REMOTE_ID)))).toBe(
    "device-on-studio",
  );
  expect(asked).toEqual([`POST ${COMPUTER_TICKET_PATH}`]);

  // 2) Legacy peer returning `{ ticket }` alone: falls back to `GET /computer`.
  replyMode = "legacy";
  asked.length = 0;
  const legacy = await runtime.runPromise(
    Computers.use((computers) => computers.ticket(REMOTE_ID)),
  );
  expect(legacy.ticket).toBe("t-old");
  expect(asked).toEqual([`POST ${COMPUTER_TICKET_PATH}`, `GET ${COMPUTER_PATH}`]);

  // 3) Outdated peer: fails `COMPUTER_OUTDATED` and caches `outdated() === true` with 0 extra HTTP requests.
  replyMode = "outdated";
  asked.length = 0;
  const outdatedErr = await runtime.runPromise(
    Computers.use((computers) => Effect.flip(computers.ticket(REMOTE_ID))),
  );
  expect(outdatedErr._tag).toBe("COMPUTER_OUTDATED");
  expect(asked).toEqual([`POST ${COMPUTER_TICKET_PATH}`]);
  expect(
    await runtime.runPromise(Computers.use((computers) => computers.outdated(REMOTE_ID))),
  ).toBe(true);
  expect(asked).toEqual([`POST ${COMPUTER_TICKET_PATH}`]);

  // 4) Seed OTHER_ID's valid cache, then let REMOTE_ID spoof OTHER_ID:
  //    must reject with COMPUTER_NOT_THE_SAME and leave OTHER_ID's cache untouched.
  await runtime.runPromise(Computers.use((computers) => computers.ticket(OTHER_ID)));
  replyMode = "wrong-id";
  asked.length = 0;
  const wrongIdErr = await runtime.runPromise(
    Computers.use((computers) => Effect.flip(computers.ticket(REMOTE_ID))),
  );
  expect(wrongIdErr._tag).toBe("COMPUTER_NOT_THE_SAME");
  expect(await runtime.runPromise(Computers.use((computers) => computers.knownAs(OTHER_ID)))).toBe(
    "device-on-other",
  );
  expect(await runtime.runPromise(Computers.use((computers) => computers.outdated(OTHER_ID)))).toBe(
    false,
  );
});

test.skipIf(process.platform === "win32")(
  "machine-to-machine handshake, door snapshot, compressed state pushes, no-op dedup, and CBOR error containment stay within real TCP wire budgets",
  async () => {
    const remoteHome = await tempFolder("budget-remote");
    startHome(remoteHome);
    await tailscaleIn(remoteHome);
    await writeFile(
      join(remoteHome, "computer.json"),
      JSON.stringify({ id: REMOTE_ID, name: REMOTE_NAME, icon: "desktop" }),
    );
    const { server: remoteServer } = await owners(remoteHome);
    const remoteRuntime = ManagedRuntime.make(remoteServer);
    onTestFinished(() => remoteRuntime.dispose());

    // Populate the remote server's QuarkStates with the 15-quark heavy synthetic fleet.
    const heavyQuarks = syntheticHeavyQuarks(15);
    await remoteRuntime.runPromise(
      QuarkStates.use((states) => states.update((state) => ({ ...state, quarks: heavyQuarks }))),
    );
    const fullState = await remoteRuntime.runPromise(
      QuarkStates.use((states) => SubscriptionRef.get(states.state)),
    );
    expect(encodeValue(fullState).byteLength).toBeGreaterThan(1_000_000);

    // Start remote listener and put our raw TCP byte-counting proxy in front of it.
    const remoteDoor = await remoteRuntime.runPromise(Effect.service(WindowDoor));
    await remoteRuntime.runPromise(
      Devices.use((devices) =>
        Effect.andThen(
          devices.listening({ address: ADDRESS_PORT, door: remoteDoor.port }),
          devices.serve(true),
        ),
      ),
    );
    const proxy = await startWireProxy(remoteDoor.port);
    onTestFinished(() => proxy.close());

    // Pair a client computer with the remote server.
    const linkUrl = await remoteRuntime.runPromise(
      Devices.use((devices) => devices.link("terminal", () => Effect.succeed(true))),
    );
    const token = new URL(linkUrl).hash.slice(1);
    const pairBody = new URLSearchParams({ token, code: CODE, name: "MacBook" }).toString();
    const pairRes = await new Promise<{ status: number; setCookie: string }>((done, fail) => {
      const req = httpRequest(
        {
          host: "127.0.0.1",
          port: remoteDoor.port,
          path: "/pair",
          method: "POST",
          headers: {
            host: REMOTE_HOST,
            origin: REMOTE_ORIGIN,
            "content-type": "application/x-www-form-urlencoded",
            "content-length": Buffer.byteLength(pairBody),
          },
        },
        (res) => {
          res.resume();
          res.on("end", () => {
            const raw = res.headers["set-cookie"];
            done({
              status: res.statusCode ?? 0,
              setCookie: Array.isArray(raw) ? raw.join("; ") : (raw ?? ""),
            });
          });
        },
      );
      req.on("error", fail);
      req.end(pairBody);
    });
    expect(pairRes.status).toBe(204);
    const cookieName = sessionCookieName(ADDRESS_PORT);
    const session = new RegExp(`${cookieName}=([^;]+)`).exec(pairRes.setCookie)?.[1];
    expect(session).toBeTruthy();

    // Boot the narrow client Computers layer (never calls `owners()`, so remote's
    // `tailscaleIn` PATH stub stays intact through teardown).
    const clientHome = await tempFolder("budget-client");
    startHome(clientHome);
    await writeFile(
      join(clientHome, "computer.json"),
      JSON.stringify({ id: CLIENT_ID, name: "MacBook", icon: "laptop" }),
    );
    await writeFile(
      join(clientHome, "computers.json"),
      JSON.stringify({
        computers: [
          {
            id: REMOTE_ID,
            name: REMOTE_NAME,
            icon: "desktop",
            origin: REMOTE_ORIGIN,
            session,
          },
        ],
      }),
    );
    const clientRuntime = ManagedRuntime.make(clientComputersLayer(clientHome, proxy.port));
    onTestFinished(() => clientRuntime.dispose());

    // 1) Machine-to-machine connect handshake (`Computers.ticket`): 1 HTTP RTT.
    proxy.reset();
    const bought = await clientRuntime.runPromise(
      Computers.use((computers) => computers.ticket(REMOTE_ID)),
    );
    const handshake = proxy.totals();
    recordMetric("handshakeHttpRequests", handshake.httpPaths.length, "count");
    recordMetric("handshakeWireBytes", handshake.toClient + handshake.toServer);
    expect(handshake.httpPaths).toEqual([`POST ${COMPUTER_TICKET_PATH}`]);
    expect(handshake.httpPaths).toHaveLength(BUDGET.handshakeHttpRequests);
    expect(handshake.toClient + handshake.toServer).toBeLessThanOrEqual(BUDGET.handshakeWireBytes);

    // 2) Cold remote WebSocket connect (must negotiate `permessage-deflate`) + `matter.state`.
    proxy.reset();
    const wsUrl = new URL(bought.door);
    wsUrl.search = new URLSearchParams({
      ticket: bought.ticket,
      renderer: __MATTER_BUILD__,
    }).toString();
    const held = holdSocket(wsUrl.href);
    onTestFinished(() => held.socket.close());
    const client = doorClient(held, async () => undefined);
    await client.snapshot;
    const connectWire = proxy.totals();
    recordMetric("connectSnapshotWireBytes", connectWire.toClient);
    expect(connectWire.wsExtensions.some((ext) => ext.includes("permessage-deflate"))).toBe(true);
    expect(connectWire.toClient).toBeLessThanOrEqual(BUDGET.connectSnapshotWireBytes);

    proxy.reset();
    const state = (await client.call("matter.state", [])) as MatterState;
    const stateReplyWire = proxy.totals();
    const stateReplyDecoded = encodeValue(state).byteLength;
    recordMetric("stateReplyWireBytes", stateReplyWire.toClient);
    recordMetric("stateReplyDecodedBytes", stateReplyDecoded);
    expect(state.quarks).toHaveLength(15);
    expect(shellServing(state.quarks).kind).toBe("one");
    expect(stateReplyWire.toClient).toBeLessThanOrEqual(BUDGET.stateReplyWireBytes);
    expect(stateReplyDecoded).toBeLessThanOrEqual(BUDGET.stateReplyDecodedBytes);

    // 3) Single quark status change push (`matter.subscribe`).
    const pushedStatuses: (string | undefined)[] = [];
    const pushedStates: MatterState[] = [];
    const waitForStatus = (expected: string) =>
      new Promise<MatterState>((done) => {
        const stop = client.listen("matter.subscribe", (next) => {
          const cast = next as MatterState;
          if (cast.quarks[0]?.status === expected) {
            stop();
            done(cast);
          }
        });
      });
    client.listen("matter.subscribe", (next) => {
      const cast = next as MatterState;
      pushedStates.push(cast);
      pushedStatuses.push(cast.quarks[0]?.status);
    });

    proxy.reset();
    const failedArrived = waitForStatus("failed");
    await remoteRuntime.runPromise(
      QuarkStates.use((states) =>
        states.update((current) => ({
          ...current,
          quarks: current.quarks.map((quark, index) =>
            index === 0 ? { ...quark, status: "failed" as const, error: "synthetic crash" } : quark,
          ),
        })),
      ),
    );
    const failedState = await failedArrived;
    const singlePushWire = proxy.totals();
    const singlePushDecoded = encodeValue(failedState).byteLength;
    recordMetric("singlePushWireBytes", singlePushWire.toClient);
    recordMetric("singlePushDecodedBytes", singlePushDecoded);
    expect(failedState.quarks[0]?.status).toBe("failed");
    expect(singlePushWire.toClient).toBeLessThanOrEqual(BUDGET.singlePushWireBytes);
    expect(singlePushDecoded).toBeLessThanOrEqual(BUDGET.singlePushDecodedBytes);

    // 4) No-op update + unencodable CBOR emission followed by a distinct valid state:
    //    neither the no-op nor the bad emission may emit a push or kill the push fiber,
    //    and the subsequent valid state must be the ONLY push received after `"failed"`.
    await remoteRuntime.runPromise(
      QuarkStates.use((states) => states.update((current) => ({ ...current }))),
    );
    await remoteRuntime.runPromise(
      QuarkStates.use((states) =>
        states.update((current) => ({
          ...current,
          quarks: current.quarks.map((quark, index) =>
            index === 0
              ? ({ ...quark, error: new Error("unencodable") } as unknown as QuarkDescriptor)
              : quark,
          ),
        })),
      ),
    );
    const recoveredArrived = waitForStatus("ready");
    await remoteRuntime.runPromise(
      QuarkStates.use((states) =>
        states.update((current) => ({
          ...current,
          quarks: current.quarks.map((quark, index) =>
            index === 0 ? { ...quark, status: "ready" as const, run: 2, error: undefined } : quark,
          ),
        })),
      ),
    );
    await recoveredArrived;
    expect(pushedStatuses).toEqual(["failed", "ready"]);
  },
);
