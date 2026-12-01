import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { expect, test } from "vitest";
import { loadSession, saveSession } from "../src/home/agent-sessions.ts";
import { loadAgentSettings, saveAgentSettings } from "../src/home/agent-settings.ts";
import { AppServers } from "../src/home/app-servers.ts";
import { Appearance } from "../src/home/appearance.ts";
import { ThisComputer } from "../src/home/computer.ts";
import { openComputers, writeComputers } from "../src/home/computers.ts";
import { conversationFiles, loadEngine, saveEngine } from "../src/home/conversation-files.ts";
import { openDevices, writeDevices } from "../src/home/devices.ts";
import { readDictationKey, writeDictationKey } from "../src/home/dictation.ts";
import { keepForward, listenKept } from "../src/home/door-ports.ts";
import { loadEngineOptions, saveEngineOptions } from "../src/home/engine-options.ts";
import { STRICT } from "../src/home/file.ts";
import { loadHelper, saveHelper } from "../src/home/helpers.ts";
import { loadFollowed, saveFollowed } from "../src/home/helpers-elsewhere.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { HOME_FORMAT, readHeader, stampHome } from "../src/home/home-format.ts";
import { loadTree, saveTree } from "../src/home/linked-trees.ts";
import { loadListingFloor, saveListingFloor } from "../src/home/listing-floor.ts";
import { loadMarketplaces, saveMarketplaces } from "../src/home/marketplaces.ts";
import { endpointCredentials, endpointPort, endpointToken, saveEndpoint } from "../src/home/mcp.ts";
import { NotificationAnswers } from "../src/home/notifications.ts";
import { Onboarding } from "../src/home/onboarding.ts";
import { Permissions } from "../src/home/permissions.ts";
import { Person } from "../src/home/person.ts";
import { AgentPreferences, ViewPreferences } from "../src/home/preferences.ts";
import { processRecords } from "../src/home/processes.ts";
import { loadRecord, saveDescriptor, validDescriptor } from "../src/home/quark-agents.ts";
import { Schedules } from "../src/home/schedules.ts";
import { QuarkSecrets } from "../src/home/secrets.ts";
import { copyToolImage, keepToolImages, toolImagePath } from "../src/home/tool-images.ts";
import { Transcript, transcriptFile } from "../src/home/transcript.ts";
import { type Entry, entrySchema } from "../src/home/transcript-schema.ts";
import { readFeedSince, writeFeedSince } from "../src/home/update-feed.ts";
import { readDevelopment, writeDevelopment } from "../src/sdk/build/development.ts";
import { Attachments, safeName } from "../src/server/attachments.ts";
import { receiveFile } from "../src/server/received.ts";
import { inHome, loadInstalledQuarks, onHome, runOnHome, setQuarkEnabled } from "./home.ts";
import { owners } from "./main-owners.ts";
import { writePackage } from "./package-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

// The first public release's real file shapes, frozen at format 7: every later
// Matter opens this home. Some strings use code points beyond the Basic
// Multilingual Plane, at their formats' character limits. Reading and writing
// each record must preserve its bytes.
const FIXTURE = resolve("tests/fixtures/home-format-7");

const HELPER_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const LINKED_DEVICE = "3b5d7f91-2c4e-4a6b-8d8f-1b3c5d7e9f10";
const LINKED_TREE = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const MAIL_INSTALLATION = "5d6f8c1e-2b3a-4c5d-9e8f-0a1b2c3d4e5f";
const ATTACHMENT_ID = "7c6b1d1e-0000-4000-8000-000000000001";
const SECRET_HASH = "8c284055dbb54b7f053a2dc612c3727c7aa36354361055f2110f4903ea8ee29c";
const TOOL_IMAGE_HASH = "63ef318d96b5d0d0ceba6e04a4e622b1158335cdc67c49e27839132c6f655058";
const RECEIVED_ID = "4d2a1b3c-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

const FIXTURE_PROCESSES = [
  { pid: 4194305, started: "00000000-0000-0000-0000-000000000000:12345", ends: "group" as const },
  { pid: 4194306, started: "Thu Jan  1 00:00:00 1970", ends: "process" as const },
  { pid: 4194307, started: "133800000000000000", ends: "session" as const },
];

async function fixtureHome() {
  const home = join(await tempFolder("home-format-7"), "home");
  await cp(FIXTURE, home, { recursive: true });
  return home;
}
const bytes = (path: string) => readFile(path, "utf8");
/** The fixture's file and the home's, after `rewrite` wrote it back. */
async function rewritten(path: string, rewrite: (home: string) => Promise<unknown>) {
  const home = await fixtureHome();
  await rewrite(home);
  return {
    written: await readFile(join(home, path)),
    fixture: await readFile(join(FIXTURE, path)),
  };
}

/** Recursively lists every regular file under `root`, as sorted `/`-separated paths. */
async function listFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
}

const withHome = <A, E>(home: string, effect: Effect.Effect<A, E, Home | HomeFiles>) =>
  Effect.runPromise(
    effect.pipe(Effect.provide(Layer.provideMerge(HomeFiles.layer, Home.layerTest(home)))),
  );

const ROUND_TRIPS: readonly [string, (home: string) => Promise<unknown>][] = [
  [
    "home.json",
    async (home) => {
      const header = readHeader(home);
      expect(header).toEqual({ kind: "format", format: HOME_FORMAT });
      const stamped = join(await tempFolder("home-format-7-stamp"), "home");
      stampHome(stamped, HOME_FORMAT);
      expect(await bytes(join(stamped, "home.json"))).toBe(await bytes(join(home, "home.json")));
    },
  ],
  [
    "computer.json",
    (home) =>
      Effect.runPromise(
        ThisComputer.use((computer) =>
          Effect.flatMap(computer.now, (now) =>
            computer.change({ name: now.name, icon: now.icon }),
          ),
        ).pipe(Effect.provide(onHome(home, ThisComputer.layer))),
      ),
  ],
  [
    "computers.json",
    (home) =>
      withHome(
        home,
        Effect.flatMap(openComputers, ({ value }) => writeComputers(value.computers)),
      ),
  ],
  [
    "devices.json",
    (home) =>
      withHome(
        home,
        Effect.flatMap(openDevices, ({ value }) => writeDevices(value.devices)),
      ),
  ],
  [
    "development.json",
    async (home) => {
      const development = await Effect.runPromise(readDevelopment(home));
      if (!development) throw new Error("Missing development selection");
      await Effect.runPromise(writeDevelopment(home, development));
    },
  ],
  [
    "door.json",
    (home) =>
      inHome(
        home,
        Effect.gen(function* () {
          const { ports } = yield* listenKept((port) => Effect.succeed({ port }));
          yield* keepForward(ports, Boolean(ports.forward));
        }),
      ),
  ],
  [
    "processes.json",
    async (home) => {
      const records = processRecords(home);
      // Opening decoded the fixture's three real records strictly; reap forgets dead PIDs cleanly.
      expect(await records.reap()).toEqual([]);
      expect(await bytes(join(home, "processes.json"))).toBe("[]\n");
      for (const entry of FIXTURE_PROCESSES) records.add(entry);
    },
  ],
  [
    "permissions.json",
    (home) =>
      Effect.runPromise(
        Permissions.use((s) => s.setSeeWindows(false)).pipe(
          Effect.provide(onHome(home, Permissions.layer)),
        ),
      ),
  ],
  [
    "installed.json",
    async (home) => {
      // Place each recorded package's manifest in the temp copy so loadInstalledQuarks
      // checks every stored manifest cleanly with zero errors and a declared kit.
      const raw = JSON.parse(await bytes(join(home, "installed.json"))) as Record<
        string,
        { hash: string; manifest: Record<string, unknown> }
      >;
      for (const entry of Object.values(raw)) {
        const dir = join(home, "packages", entry.hash);
        await mkdir(dir, { recursive: true });
        await writePackage(dir);
        await writeFile(join(dir, "quark.json"), `${JSON.stringify(entry.manifest, null, 2)}\n`);
      }
      const loaded = await loadInstalledQuarks(home);
      expect(loaded).toHaveLength(5);
      for (const quark of loaded) {
        expect(quark.error, `${quark.manifest.id} had an unexpected error`).toBeUndefined();
        expect(quark.manifest.kit, `${quark.manifest.id} must name its kit`).toBeDefined();
      }
      await setQuarkEnabled(home, "mail", true);
    },
  ],
  [
    "schedules.json",
    (home) =>
      Effect.runPromise(
        Schedules.use((s) => s.change((now) => Effect.succeed(now))).pipe(
          Effect.provide(onHome(home, Schedules.layer)),
        ),
      ),
  ],
  [
    "appearance.json",
    (home) =>
      Effect.runPromise(
        Appearance.use((s) => Effect.flatMap(s.current, (now) => s.save(now.appearance))).pipe(
          Effect.provide(onHome(home, Appearance.layer)),
        ),
      ),
  ],
  [
    "onboarding.json",
    (home) =>
      Effect.runPromise(
        Onboarding.use((s) => Effect.flatMap(s.current, s.save)).pipe(
          Effect.provide(onHome(home, Onboarding.layer)),
        ),
      ),
  ],
  [
    "person.json",
    (home) =>
      Effect.runPromise(
        Person.use((s) => Effect.flatMap(s.current, s.save)).pipe(
          Effect.provide(onHome(home, Person.layer)),
        ),
      ),
  ],
  [
    "view-preferences.json",
    (home) =>
      Effect.runPromise(
        ViewPreferences.use((s) =>
          Effect.flatMap(s.snapshot, (now) =>
            now.ok ? s.save(now.preferences) : Effect.die(now.problem),
          ),
        ).pipe(Effect.provide(onHome(home, ViewPreferences.layer))),
      ),
  ],
  [
    "agent-preferences.json",
    (home) =>
      Effect.runPromise(
        AgentPreferences.use((s) =>
          Effect.flatMap(s.snapshot, (now) =>
            now.ok ? s.save(now.preferences) : Effect.die(now.problem),
          ),
        ).pipe(Effect.provide(onHome(home, AgentPreferences.layer))),
      ),
  ],
  [
    "marketplaces.json",
    async (home) =>
      Effect.runPromise(saveMarketplaces(home, await Effect.runPromise(loadMarketplaces(home)))),
  ],
  [
    "marketplace-listing.json",
    async (home) => {
      const issued = await Effect.runPromise(loadListingFloor(home));
      if (issued === undefined) throw new Error("Missing listing floor");
      await Effect.runPromise(saveListingFloor(home, issued));
    },
  ],
  [
    "update-feed.json",
    async (home) => {
      const since = await Effect.runPromise(readFeedSince(home));
      if (since === undefined) throw new Error("Missing update feed timestamp");
      await Effect.runPromise(writeFeedSince(home, since));
    },
  ],
  [
    "mcp.json",
    async (home) => {
      expect(await Effect.runPromise(endpointPort(home))).toBe(47123);
      await Effect.runPromise(
        saveEndpoint(home, {
          url: "http://127.0.0.1:47123/mcp",
        }),
      );
    },
  ],
  [
    "mcp-token",
    async (home) => {
      const token = await Effect.runPromise(endpointToken(home));
      expect(token).toMatch(/^[a-f0-9]{64}$/);
    },
  ],
  [
    "notifications.json",
    async (home) => {
      await Effect.runPromise(
        NotificationAnswers.use((s) => s.set("other-installation_1", false)).pipe(
          Effect.provide(onHome(home, NotificationAnswers.layer)),
        ),
      );
    },
  ],
  [
    "app-servers.json",
    async (home) => {
      const run = runOnHome(home, AppServers.layer);
      const servers = await run(AppServers);
      const other = {
        engine: "codex" as const,
        server: "linear",
        identity: { digest: "c".repeat(64), declared: "config.toml", reached: "linear.app" },
      };
      await run(servers.allow(other, await run(servers.revision)));
      await run(servers.revoke(other));
    },
  ],
  ["dictation.json", (home) => inHome(home, Effect.flatMap(readDictationKey, writeDictationKey))],
  [
    "agent/settings.json",
    async (home) =>
      inHome(
        home,
        Effect.flatMap(loadAgentSettings(home), (settings) => saveAgentSettings(home, settings)),
      ),
  ],
  [
    "agent/engine.json",
    async (home) => {
      const files = conversationFiles(join(home, "agent"));
      const engine = await inHome(home, loadEngine(files));
      if (engine) await inHome(home, saveEngine(files, engine));
    },
  ],
  [
    "agent/transcript.jsonl",
    async (home) => {
      const path = conversationFiles(join(home, "agent")).journal;
      const rawLines = (await bytes(path)).trimEnd().split("\n");
      const decoded: Entry[] = rawLines.map((line) =>
        Schema.decodeUnknownSync(entrySchema)(JSON.parse(line), STRICT),
      );
      // Opening repairs only the live `sending` record to `unknown` and drops nothing.
      const disk = transcriptFile(path);
      const opened = await Effect.runPromise(Transcript.open(disk));
      const entries = opened.list();
      expect(entries).toHaveLength(decoded.length);
      expect(entries.some((entry) => entry.id === "damaged-lines")).toBe(false);
      expect(opened.get("u-sending")).toMatchObject({
        delivery: { state: "unknown", turn: "t5" },
      });
      for (const entry of decoded) {
        if (entry.id === "u-sending") continue;
        expect(opened.get(entry.id)).toEqual(entry);
      }
      // Writing every decoded record through the live writer (`Transcript.put`)
      // reproduces the fixture byte for byte, including `sending`.
      const freshPath = join(await tempFolder("home-format-7-transcript"), "transcript.jsonl");
      const fresh = await Effect.runPromise(Transcript.open(transcriptFile(freshPath)));
      for (const entry of decoded) await Effect.runPromise(fresh.put(entry));
      await writeFile(path, await readFile(freshPath));
    },
  ],
  ...(["claude", "codex", "opencode", "pi", "antigravity"] as const).flatMap((engine) => [
    [
      `agent/${engine}/options.json`,
      async (home: string) => {
        const options = await inHome(home, loadEngineOptions(home, engine));
        if (options) await inHome(home, saveEngineOptions(home, engine, options));
      },
    ] as [string, (home: string) => Promise<unknown>],
    [
      `agent/session.${engine}.json`,
      async (home: string) => {
        const path = conversationFiles(join(home, "agent")).session(engine);
        await inHome(
          home,
          Effect.flatMap(loadSession(path), (file) => saveSession(path, file)),
        );
      },
    ] as [string, (home: string) => Promise<unknown>],
  ]),
  [
    `agent/attachments/${ATTACHMENT_ID}/.record.json`,
    async (home) => {
      const attachment = JSON.parse(
        await bytes(join(home, "agent", "attachments", ATTACHMENT_ID, ".record.json")),
      );
      await Effect.runPromise(
        Attachments.use((store) => store.commit([attachment])).pipe(
          Effect.provide(Attachments.layer.pipe(Layer.provide(Home.layerTest(home)))),
        ),
      );
    },
  ],
  [
    `agent/attachments/${ATTACHMENT_ID}/note.txt`,
    async (home) => {
      const copied = await Effect.runPromise(
        Attachments.use((store) => store.copy(ATTACHMENT_ID, "note.txt")).pipe(
          Effect.provide(Attachments.layer.pipe(Layer.provide(Home.layerTest(home)))),
        ),
      );
      expect(copied).toBe(join(home, "agent", "attachments", ATTACHMENT_ID, "note.txt"));
    },
  ],
  [
    `agent/images/${TOOL_IMAGE_HASH}.png`,
    async (home) => {
      const raw = await readFile(join(home, "agent", "images", `${TOOL_IMAGE_HASH}.png`));
      const target = await tempFolder("home-format-7-image");
      const kept = await Effect.runPromise(
        keepToolImages(target, [{ base64: raw.toString("base64") }], (line) => {
          throw new Error(line);
        }),
      );
      expect(kept).toEqual([{ id: TOOL_IMAGE_HASH, type: "image/png" }]);
      const [first] = kept;
      if (!first) throw new Error("Missing kept tool image");
      expect(await readFile(toolImagePath(target, first))).toEqual(raw);
      const copied = await tempFolder("home-format-7-image-copy");
      await Effect.runPromise(copyToolImage(join(home, "agent"), copied, first));
      expect(await readFile(toolImagePath(copied, first))).toEqual(raw);
    },
  ],
  ...["helper", "plain", "wide"].map(
    (key) =>
      [
        `agent/quarks/${MAIL_INSTALLATION}/${key}/agent.json`,
        async (home: string) => {
          const record = await inHome(home, loadRecord(home, MAIL_INSTALLATION, key));
          if (record)
            await inHome(
              home,
              saveDescriptor(home, MAIL_INSTALLATION, key, record.descriptor, record.id),
            );
        },
      ] as [string, (home: string) => Promise<unknown>],
  ),
  [
    `agent/quarks/${MAIL_INSTALLATION}/helper/engine.json`,
    async (home) => {
      const files = conversationFiles(join(home, "agent", "quarks", MAIL_INSTALLATION, "helper"));
      const engine = await inHome(home, loadEngine(files));
      if (!engine) throw new Error("Missing quark agent engine");
      await inHome(home, saveEngine(files, engine));
    },
  ],
  [
    `agent/quarks/${MAIL_INSTALLATION}/helper/session.claude.json`,
    async (home) => {
      const path = conversationFiles(
        join(home, "agent", "quarks", MAIL_INSTALLATION, "helper"),
      ).session("claude");
      await inHome(
        home,
        Effect.flatMap(loadSession(path), (file) => saveSession(path, file)),
      );
    },
  ],
  [
    `agent/quarks/${MAIL_INSTALLATION}/helper/transcript.jsonl`,
    async (home) => {
      const disk = transcriptFile(
        conversationFiles(join(home, "agent", "quarks", MAIL_INSTALLATION, "helper")).journal,
      );
      const transcript = await Effect.runPromise(Transcript.open(disk));
      const entries = transcript.list();
      expect(entries.length).toBeGreaterThanOrEqual(4);
      expect(entries.some((entry) => entry.id === "damaged-lines")).toBe(false);
      await Effect.runPromise(disk.replace(entries.map((entry) => `${JSON.stringify(entry)}\n`)));
    },
  ],
  [
    `agent/helpers/${HELPER_ID}/helper.json`,
    async (home) => {
      const address = {
        kind: "helper" as const,
        parent: { kind: "matter" as const },
        helper: HELPER_ID,
      };
      const record = await inHome(home, loadHelper(home, address));
      if (!record) throw new Error("Missing helper record");
      await inHome(home, saveHelper(home, address, record));
    },
  ],
  [
    `agent/helpers/${HELPER_ID}/engine.json`,
    async (home) => {
      const files = conversationFiles(join(home, "agent", "helpers", HELPER_ID));
      const engine = await inHome(home, loadEngine(files));
      if (!engine) throw new Error("Missing helper engine");
      await inHome(home, saveEngine(files, engine));
    },
  ],
  [
    `agent/helpers/${HELPER_ID}/session.codex.json`,
    async (home) => {
      const path = conversationFiles(join(home, "agent", "helpers", HELPER_ID)).session("codex");
      await inHome(
        home,
        Effect.flatMap(loadSession(path), (file) => saveSession(path, file)),
      );
    },
  ],
  [
    `agent/helpers/${HELPER_ID}/transcript.jsonl`,
    async (home) => {
      const disk = transcriptFile(
        conversationFiles(join(home, "agent", "helpers", HELPER_ID)).journal,
      );
      const transcript = await Effect.runPromise(Transcript.open(disk));
      const entries = transcript.list();
      expect(entries.length).toBeGreaterThanOrEqual(4);
      expect(entries.some((entry) => entry.id === "damaged-lines")).toBe(false);
      await Effect.runPromise(disk.replace(entries.map((entry) => `${JSON.stringify(entry)}\n`)));
    },
  ],
  [
    "agent/helpers-elsewhere.json",
    async (home) => {
      const helpers = await inHome(home, loadFollowed(home));
      expect(helpers.length).toBeGreaterThan(0);
      await inHome(home, saveFollowed(home, helpers));
    },
  ],
  [
    `linked/${LINKED_DEVICE}/${LINKED_TREE}/tree.json`,
    async (home) => {
      const tree = { kind: "computer" as const, device: LINKED_DEVICE, tree: LINKED_TREE };
      const record = await inHome(home, loadTree(home, tree));
      if (!record) throw new Error("Missing linked tree record");
      await inHome(home, saveTree(home, tree, record));
    },
  ],
  [
    `secrets/${MAIL_INSTALLATION}/${SECRET_HASH}.secret`,
    async (home) => {
      const value = await Effect.runPromise(
        QuarkSecrets.use((store) =>
          Effect.gen(function* () {
            const read = yield* store.get(MAIL_INSTALLATION, "api-key");
            if (read === null) throw new Error("Missing fixture secret");
            yield* store.set(MAIL_INSTALLATION, "api-key", read);
            return read;
          }),
        ).pipe(Effect.provide(QuarkSecrets.layer.pipe(Layer.provide(Home.layerTest(home))))),
      );
      expect(value).toBe("example-secret-value");
    },
  ],
  [
    `received/${RECEIVED_ID}/dropped.txt`,
    async (home) => {
      const raw = await readFile(join(home, "received", RECEIVED_ID, "dropped.txt"));
      expect(safeName("dropped.txt")).toBe("dropped.txt");
      const temp = await tempFolder("home-format-7-received");
      const { path } = await Effect.runPromise(receiveFile(temp, "dropped.txt", raw));
      expect(path).toMatch(/received[/\\][0-9a-f-]{36}[/\\]dropped\.txt$/);
      expect(await readFile(path)).toEqual(raw);
    },
  ],
];

test.each(ROUND_TRIPS)("%s reads, and is written back byte for byte", async (path, rewrite) => {
  const { written, fixture } = await rewritten(path, rewrite);
  expect(written.equals(fixture)).toBe(true);
});

test("every file in the home-format-7 fixture has a byte-for-byte round-trip test", async () => {
  const onDisk = await listFiles(FIXTURE);
  const tested = ROUND_TRIPS.map(([path]) => path).sort();
  expect(onDisk).toEqual(tested);
});

/** Extracts every literal entry `kind`, `turn.outcome`, and `delivery.state`
 * declared in `entrySchema`'s AST so any union addition fails coverage. */
function schemaTranscriptValues() {
  const kinds = new Set<string>();
  const outcomes = new Set<string>();
  const deliveries = new Set<string>();
  const visit = (ast: unknown) => {
    if (!ast || typeof ast !== "object" || !("_tag" in ast)) return;
    const node = ast as {
      _tag: string;
      types?: readonly unknown[];
      propertySignatures?: readonly { name: unknown; type: unknown }[];
      literal?: unknown;
    };
    if (node._tag === "Union" && node.types) {
      for (const member of node.types) visit(member);
      return;
    }
    if (node._tag !== "Objects" || !node.propertySignatures) return;
    const prop = (name: string) => node.propertySignatures?.find((p) => p.name === name)?.type;
    const kind = prop("kind") as { _tag?: string; literal?: unknown } | undefined;
    if (kind?._tag === "Literal" && typeof kind.literal === "string") kinds.add(kind.literal);
    const outcome = prop("outcome") as { _tag?: string; literal?: unknown } | undefined;
    if (outcome?._tag === "Literal" && typeof outcome.literal === "string")
      outcomes.add(outcome.literal);
    const delivery = prop("delivery") as { _tag?: string; types?: readonly unknown[] } | undefined;
    if (delivery?._tag === "Union" && delivery.types) {
      for (const variant of delivery.types) {
        const obj = variant as {
          _tag?: string;
          propertySignatures?: readonly { name: unknown; type: unknown }[];
        };
        if (obj._tag !== "Objects") continue;
        const state = obj.propertySignatures?.find((p) => p.name === "state")?.type as
          | { _tag?: string; literal?: unknown }
          | undefined;
        if (state?._tag === "Literal" && typeof state.literal === "string")
          deliveries.add(state.literal);
      }
    }
  };
  visit(entrySchema.ast);
  return {
    kinds: [...kinds].sort(),
    outcomes: [...outcomes].sort(),
    deliveries: [...deliveries].sort(),
  };
}

test("agent/transcript.jsonl covers every entry kind, turn outcome, delivery state, tool card and usageLimit resetsAt in entrySchema", async () => {
  const raw = await readFile(join(FIXTURE, "agent", "transcript.jsonl"), "utf8");
  const lines = raw.trimEnd().split("\n");
  const entries: Entry[] = lines.map((line) =>
    Schema.decodeUnknownSync(entrySchema)(JSON.parse(line), STRICT),
  );
  const schema = schemaTranscriptValues();
  expect([...new Set(entries.map((e) => e.kind))].sort()).toEqual(schema.kinds);
  expect(
    [...new Set(entries.filter((e) => e.kind === "turn").map((e) => e.outcome))].sort(),
  ).toEqual(schema.outcomes);
  expect(
    [
      ...new Set(
        entries
          .filter((e) => e.kind === "user" || e.kind === "matter")
          .map((e) => e.delivery.state),
      ),
    ].sort(),
  ).toEqual(schema.deliveries);
  expect(
    entries.some((e) => e.kind === "tool" && e.card !== undefined && e.card.call.length > 0),
  ).toBe(true);
  expect(
    entries.some(
      (e) =>
        e.kind === "turn" &&
        e.outcome === "failed" &&
        e.cause?.kind === "usageLimit" &&
        typeof e.cause.resetsAt === "number",
    ),
  ).toBe(true);
});

/** Strict decoders for every file a fresh Matter writes into a new home.
 * Each returns decoded values (comparing exact values where deterministic and
 * concrete shapes/invariants where IDs or ports are freshly generated). */
const FRESH_DECODERS: Readonly<Record<string, (home: string) => Promise<unknown>>> = {
  "home.json": async (home) => {
    const header = readHeader(home);
    expect(header).toEqual({ kind: "format", format: HOME_FORMAT });
    return header;
  },
  "computer.json": async (home) => {
    const computer = await Effect.runPromise(
      ThisComputer.use((service) => service.now).pipe(
        Effect.provide(onHome(home, ThisComputer.layer)),
      ),
    );
    expect(computer.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(computer.name.length).toBeGreaterThan(0);
    return {
      hasId: Boolean(computer.id),
      hasName: Boolean(computer.name),
      iconKind: typeof computer.icon,
    };
  },
  "development.json": async (home) => {
    const development = await Effect.runPromise(readDevelopment(home));
    expect(development).toBeDefined();
    if (!development) throw new Error("Missing development.json");
    if ("problem" in development) {
      expect(development.problem.code).toEqual(expect.any(String));
      expect(development.problem.message.length).toBeGreaterThan(0);
      return { variant: "problem" };
    }
    expect(development.kit.length).toBeGreaterThan(0);
    expect(development.packages.length).toBeGreaterThan(0);
    return { variant: "ready", kit: development.kit, packages: development.packages };
  },
  "door.json": async (home) => {
    const raw = JSON.parse(await bytes(join(home, "door.json"))) as Record<string, unknown>;
    expect(raw).not.toHaveProperty("address");
    return inHome(
      home,
      Effect.gen(function* () {
        const { ports } = yield* listenKept((port) => Effect.succeed({ port }));
        expect(ports.address).toBe(7345);
        expect(ports.door).toBeGreaterThanOrEqual(1);
        expect(ports.door).toBeLessThanOrEqual(65_535);
        return { address: ports.address, validPort: true };
      }),
    );
  },
  "mcp.json": async (home) => {
    const raw = JSON.parse(await bytes(join(home, "mcp.json"))) as Record<string, unknown>;
    expect(Object.keys(raw)).toEqual(["url"]);
    const port = await Effect.runPromise(endpointPort(home));
    expect(port).toBeGreaterThan(0);
    const credentials = await Effect.runPromise(endpointCredentials(home));
    if (!credentials) throw new Error("Missing MCP credentials");
    expect(credentials.url).toBe(`http://127.0.0.1:${port}/mcp`);
    expect(credentials.token).toMatch(/^[a-f0-9]{64}$/);
    return { localPath: new URL(credentials.url).pathname };
  },
  "mcp-token": async (home) => {
    const token = await Effect.runPromise(endpointToken(home));
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    return { length: token.length };
  },
  "processes.json": async (home) => {
    const raw = JSON.parse(await bytes(join(home, "processes.json"))) as unknown[];
    expect(Array.isArray(raw)).toBe(true);
    const records = processRecords(home);
    const reaped = await records.reap();
    expect(reaped).toEqual([]);
    return { count: raw.length, reaped };
  },
};

/** Ephemeral runtime, build and scratch folders/files outside the frozen home format. */
const EPHEMERAL_PREFIXES = [
  "home.lock",
  "logs/",
  "cache/",
  "kit/",
  "bin/",
  "development/",
  "packages/",
];

/** The person's own work skipped by the drift test because a fresh home has none
 * (not because it is ephemeral). */
const FRESH_ABSENT_PREFIXES = ["workshop/"];

/** Browser-kept user data (window areas, drafts, outbox of waiting messages,
 * waiting files) managed by Chromium outside the home JSON format and never
 * migrated by a home migration. */
const BROWSER_STORAGE_PREFIXES = ["electron/"];

const DRIFT_SKIPPED_PREFIXES = [
  ...EPHEMERAL_PREFIXES,
  ...FRESH_ABSENT_PREFIXES,
  ...BROWSER_STORAGE_PREFIXES,
];

/** Top-level key types for a JSON object file, to verify fresh writes introduce no missing fields. */
async function jsonKeyTypes(file: string): Promise<Record<string, string> | undefined> {
  const parsed: unknown = JSON.parse(await bytes(file));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  return Object.fromEntries(
    Object.entries(parsed).map(([key, value]) => [
      key,
      Array.isArray(value) ? "array" : typeof value,
    ]),
  );
}

// Note on what this drift test CANNOT see: booting a fresh Matter server only
// writes the first-boot files (`home.json`, `computer.json`, `door.json`,
// `mcp.json`, `mcp-token`, `processes.json`, `development.json`). Any file
// written only after first boot (preferences, appearance, person, onboarding,
// dictation, permissions, notifications, app-servers, schedules, installed
// quarks, marketplaces, listing floor, update feed, devices, computers,
// transcripts, sessions, engine options, attachments, tool images, secrets,
// helpers, quark agents, linked trees, received files) is never created by a
// bare boot — which is why `tests/fixtures/home-format-7/` holds them by hand
// and `ROUND_TRIPS` tests every one byte for byte.
test("every persisted file a fresh Matter writes into a new home is in the fixture and decodes identically", async () => {
  const fresh = join(await tempFolder("fresh-home-drift"), "home");
  const { server } = await owners(fresh);
  const scope = await Effect.runPromise(Scope.make());
  try {
    await Effect.runPromise(Layer.build(server).pipe(Scope.provide(scope)));
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
  const fixtureCopy = await fixtureHome();
  const fixtureFiles = new Set(await listFiles(fixtureCopy));
  const written = (await listFiles(fresh)).filter(
    (path) => !DRIFT_SKIPPED_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix)),
  );
  // A fresh server must at least stamp home.json, computer.json, door.json, mcp.json and mcp-token.
  expect(written).toEqual(
    expect.arrayContaining(["home.json", "computer.json", "door.json", "mcp.json", "mcp-token"]),
  );
  // Also always check processes.json and development.json explicitly even if a fresh boot omits one.
  const checked = [...new Set([...written, "processes.json", "development.json"])];
  for (const path of checked) {
    expect(fixtureFiles.has(path), `${path} is missing from tests/fixtures/home-format-7`).toBe(
      true,
    );
    const decode = FRESH_DECODERS[path];
    if (!decode)
      throw new Error(
        `${path} was written to a fresh home but has no strict decoder in FRESH_DECODERS`,
      );
    const fixtureDecoded = await decode(fixtureCopy);
    if (!written.includes(path)) continue;
    const freshDecoded = await decode(fresh);
    if (path === "processes.json") {
      // Fresh boot has 0 leftover processes; the frozen fixture holds 3 real records.
      expect(freshDecoded).toEqual({ count: 0, reaped: [] });
      expect(fixtureDecoded).toEqual({ count: FIXTURE_PROCESSES.length, reaped: [] });
    } else if (path === "development.json") {
      // Fresh test boot lacks dist/artifacts/kit so writes { problem }; fixture holds the ready shape.
      expect(freshDecoded).toEqual({ variant: "problem" });
      expect(fixtureDecoded).toEqual({
        variant: "ready",
        kit: "kit/0123456789abcdef/packages",
        packages:
          "development/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef/node_modules",
      });
    } else {
      expect(freshDecoded).toEqual(fixtureDecoded);
      if (path.endsWith(".json")) {
        const freshKeys = await jsonKeyTypes(join(fresh, path));
        const fixtureKeys = await jsonKeyTypes(join(fixtureCopy, path));
        if (freshKeys) expect(fixtureKeys).toMatchObject(freshKeys);
      }
    }
  }
});

test("a limit counts characters: an agent named one past it isn't kept", () => {
  const descriptor = { name: "🪐".repeat(64), engine: "claude" as const, folder: "/home/person" };
  expect(validDescriptor(descriptor)).toEqual(descriptor);
  expect(() => validDescriptor({ ...descriptor, name: "🪐".repeat(65) })).toThrow(
    expect.objectContaining({ code: "AGENT_DESCRIPTOR_INVALID" }),
  );
});
