import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { expect, it, test } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import { vi } from "vitest";
import {
  COMPUTER_SKILLS_SYNC_ITEM_PATH,
  COMPUTER_SKILLS_SYNC_MANIFEST_PATH,
  saysNotPaired,
} from "../src/contract/computer-paths.ts";
import {
  isPortableSegment,
  isPortableSkillName,
  SKILLS_SYNC_LIMITS,
  SKILLS_SYNC_PROTOCOL,
} from "../src/contract/skills-sync.ts";
import {
  changedVersion,
  compareVersion,
  type ItemVersion,
  nextVersion,
  reconcileItems,
  type SyncedItemHead,
  winningSetting,
} from "../src/contract/synced-items.ts";
import { deviceTickets } from "../src/door/device-tickets.ts";
import { Devices } from "../src/door/devices.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { StartSecret } from "../src/door/start-secret.ts";
import { ThisComputer } from "../src/home/computer.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import type { SkillsSyncRecord } from "../src/home/skills-sync.ts";
import { mainPoller } from "../src/quark-host/poller.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { Attachments } from "../src/server/attachments.ts";
import { ComputerAgents } from "../src/server/computer-agents.ts";
import { Computers, type Reach } from "../src/server/computers.ts";
import { UpdateDesk } from "../src/server/desks.ts";
import { PersonSkills } from "../src/server/person-skills.ts";
import { RemoteUpdate } from "../src/server/remote-update.ts";
import { listenedRoutes } from "../src/server/served-routes.ts";
import { SkillsSync } from "../src/server/skills-sync.ts";
import {
  applySkillBundle,
  packSkillBundle,
  removeSkillSafely,
  scanSkillsFolder,
  unpackSkillBundle,
} from "../src/server/skills-sync-files.ts";
import { Updates } from "../src/updates/updates.ts";
import { listenerServices, listeningWith } from "./listener-fixture.ts";
import { ownSkillsIn } from "./own-skills.ts";
import { CODE, yes } from "./pairing-fixture.ts";
import { served } from "./served-door.ts";
import { fakeTailscale } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

vi.mock(import("node:fs/promises"), { spy: true });

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";
const ID_C = "33333333-3333-4333-8333-333333333333";
const HASH_1 = "1".repeat(64);
const HASH_2 = "2".repeat(64);

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

const writeSkill = async (
  skillsRoot: string,
  name: string,
  body: string,
  options: { mtimeMs?: number; extra?: Record<string, string | Buffer>; exec?: string[] } = {},
) => {
  const folder = join(skillsRoot, name);
  await mkdir(folder, { recursive: true });
  const skillMd = join(folder, "SKILL.md");
  await writeFile(skillMd, `---\nname: ${name}\ndescription: ${name}\n---\n\n${body}\n`);
  for (const [rel, content] of Object.entries(options.extra ?? {})) {
    const dest = join(folder, rel);
    await mkdir(join(dest, ".."), { recursive: true });
    await writeFile(dest, content);
  }
  if (process.platform !== "win32") {
    for (const rel of options.exec ?? []) {
      await chmod(join(folder, rel), 0o755);
    }
  }
  if (options.mtimeMs !== undefined) {
    const at = new Date(options.mtimeMs);
    await utimes(skillMd, at, at);
    for (const rel of Object.keys(options.extra ?? {})) {
      await utimes(join(folder, rel), at, at);
    }
    await utimes(folder, at, at);
  }
};

// ━━ 1. Pure winning rule (unaware of skills) ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

test("hybrid logical clock orders sequential edits ahead even when wall clocks disagree", () => {
  // Computer A edited at 10:05; computer B's clock is 4 minutes behind (10:01).
  const vA: ItemVersion = [10_050_000, 0, ID_A];
  const vB = nextVersion(10_010_000, ID_B, vA);
  expect(vB).toEqual([10_050_000, 1, ID_B]);
  expect(compareVersion(vB, vA)).toBe(1);

  // Another immediate edit on A increments counter again.
  const vA2 = nextVersion(10_020_000, ID_A, vB);
  expect(vA2).toEqual([10_050_000, 2, ID_A]);
  expect(compareVersion(vA2, vB)).toBe(1);

  // Concurrent edits at the exact same timestamp break ties deterministically by computer ID.
  expect(compareVersion([10_000, 0, ID_A], [10_000, 0, ID_B])).toBe(-1);
  expect(compareVersion([10_000, 0, ID_B], [10_000, 0, ID_A])).toBe(1);

  // Seeding from file mtime clamps future timestamps to now.
  expect(changedVersion(20_000, 15_000, ID_A)).toEqual([15_000, 0, ID_A]);
  expect(changedVersion(12_000, 15_000, ID_A)).toEqual([12_000, 0, ID_A]);
});

test.each([
  {
    case: "remote has a new item -> pull",
    local: {} as Record<string, SyncedItemHead>,
    remote: { alpha: { hash: HASH_1, version: [100, 0, ID_B] as ItemVersion } },
    expected: [{ kind: "pull", name: "alpha", hash: HASH_1, version: [100, 0, ID_B] }],
  },
  {
    case: "local has a new item -> push",
    local: { alpha: { hash: HASH_1, version: [100, 0, ID_A] as ItemVersion } },
    remote: {} as Record<string, SyncedItemHead>,
    expected: [{ kind: "push", name: "alpha", hash: HASH_1, version: [100, 0, ID_A] }],
  },
  {
    case: "same content, higher remote version -> adoptVersion without transfer",
    local: { alpha: { hash: HASH_1, version: [100, 0, ID_A] as ItemVersion } },
    remote: { alpha: { hash: HASH_1, version: [200, 0, ID_B] as ItemVersion } },
    expected: [{ kind: "adoptVersion", name: "alpha", hash: HASH_1, version: [200, 0, ID_B] }],
  },
  {
    case: "newer remote removal wins over older local copy -> removeLocal",
    local: { alpha: { hash: HASH_1, version: [100, 0, ID_A] as ItemVersion } },
    remote: { alpha: { hash: null, version: [200, 0, ID_B] as ItemVersion } },
    expected: [{ kind: "removeLocal", name: "alpha", version: [200, 0, ID_B] }],
  },
  {
    case: "remote tombstone for unknown item is still recorded locally for A-B-C propagation",
    local: {} as Record<string, SyncedItemHead>,
    remote: { alpha: { hash: null, version: [200, 0, ID_B] as ItemVersion } },
    expected: [{ kind: "removeLocal", name: "alpha", version: [200, 0, ID_B] }],
  },
  {
    case: "newer local revival beats older remote tombstone -> push",
    local: { alpha: { hash: HASH_2, version: [300, 0, ID_A] as ItemVersion } },
    remote: { alpha: { hash: null, version: [200, 0, ID_B] as ItemVersion } },
    expected: [{ kind: "push", name: "alpha", hash: HASH_2, version: [300, 0, ID_A] }],
  },
  {
    case: "held-back skill on local side is neither overwritten nor pushed",
    local: { alpha: { hash: HASH_1, version: [100, 0, ID_A] as ItemVersion } },
    remote: { alpha: { hash: HASH_2, version: [200, 0, ID_B] as ItemVersion } },
    skipLocal: new Set(["alpha"]),
    expected: [],
  },
  {
    case: "held-back skill on remote side is not pushed",
    local: { alpha: { hash: HASH_2, version: [200, 0, ID_A] as ItemVersion } },
    remote: {} as Record<string, SyncedItemHead>,
    skipRemote: new Set(["alpha"]),
    expected: [],
  },
  {
    case: "held-back skill both sides have is not pushed over the peer's older copy",
    local: { alpha: { hash: HASH_2, version: [200, 0, ID_A] as ItemVersion } },
    remote: { alpha: { hash: HASH_1, version: [100, 0, ID_B] as ItemVersion } },
    skipRemote: new Set(["alpha"]),
    expected: [],
  },
  {
    case: "equal versions with different content are left alone",
    local: { alpha: { hash: HASH_1, version: [100, 0, ID_A] as ItemVersion } },
    remote: { alpha: { hash: HASH_2, version: [100, 0, ID_A] as ItemVersion } },
    expected: [],
  },
])("reconcileItems: $case", ({ local, remote, skipLocal, skipRemote, expected }) => {
  expect(
    reconcileItems(local, remote, {
      ...(skipLocal ? { skipLocal } : {}),
      ...(skipRemote ? { skipRemote } : {}),
    }),
  ).toEqual(expected);
});

test("winningSetting prefers any set value over unset and newer version over older", () => {
  expect(winningSetting(undefined, undefined)).toBe("same");
  expect(winningSetting(undefined, { enabled: true, version: [100, 0, ID_A] })).toBe("remote");
  expect(winningSetting({ enabled: true, version: [100, 0, ID_A] }, undefined)).toBe("local");
  expect(
    winningSetting(
      { enabled: true, version: [100, 0, ID_A] },
      { enabled: false, version: [200, 0, ID_B] },
    ),
  ).toBe("remote");
  expect(
    winningSetting(
      { enabled: true, version: [300, 0, ID_A] },
      { enabled: false, version: [200, 0, ID_B] },
    ),
  ).toBe("local");
});

// ━━ 2. Held-back skills, bundle validation & safe local apply ━━━━━━━━━━━━━━━

test("portable name checks refuse names another OS cannot hold", () => {
  expect(isPortableSkillName("release-notes")).toBe(true);
  for (const bad of [
    "",
    ".",
    "..",
    ".hidden",
    "bad:name",
    "bad*name",
    "bad?name",
    "trail.",
    "trail ",
    "CON",
    "nul.txt",
    "com1",
    "a/b",
    "a\\b",
  ]) {
    expect(isPortableSkillName(bad), `expected ${bad} to be rejected`).toBe(false);
  }
  expect(isPortableSegment("SKILL.md")).toBe(true);
  expect(isPortableSegment("file\x07.txt")).toBe(false);
});

test("scanSkillsFolder holds back symlinks, oversized skills, >500 files, and non-portable/colliding names", async () => {
  const dir = await tempFolder("skills-sync-held-back");
  const root = join(dir, "skills");
  await mkdir(root, { recursive: true });

  // Valid skill.
  await writeSkill(root, "good-skill", "Works everywhere.");

  await mkdir(join(root, "unfinished"));
  await writeFile(join(root, "unfinished", "notes.txt"), "Not a skill");

  // Top-level symlink.
  const external = join(dir, "external");
  await writeSkill(dir, "external", "Linked from outside.");
  await symlink(external, join(root, "linked-top"), "dir");

  // Nested symlink.
  await writeSkill(root, "nested-link", "Contains a symlink.");
  await symlink(join(external, "SKILL.md"), join(root, "nested-link", "extra.md"));

  // Too large (> 10 MiB).
  await writeSkill(root, "huge-skill", "Over 10 MiB.", {
    extra: { "blob.bin": Buffer.alloc(SKILLS_SYNC_LIMITS.maxSkillBytes + 1, 0x41) },
  });

  // Too many files (> 500).
  await writeSkill(root, "many-files", "Over 500 files.");
  for (let i = 0; i < SKILLS_SYNC_LIMITS.maxSkillFiles; i++) {
    await writeFile(join(root, "many-files", `f-${i}.txt`), "x");
  }

  // Non-portable name (trailing dot / reserved name on Windows) — tested on POSIX.
  if (process.platform !== "win32") {
    await writeSkill(root, "bad:name", "Colon fails on Windows.");
    await writeSkill(root, "CaseOne", "Upper.");
    await writeSkill(root, "caseone", "Lower.");
  }
  // A Mac's disk keeps the two as one folder, which clashes with nothing.
  const clash = (await readdir(root)).includes("caseone");

  const scanned = await Effect.runPromise(scanSkillsFolder(root, {}));
  const alone = process.platform !== "win32" && !clash ? ["CaseOne"] : [];
  expect([...scanned.present.keys()].sort()).toEqual([...alone, "good-skill"]);
  expect(scanned.heldBack.get("unfinished")).toBe("unreadable");
  expect(scanned.heldBack.get("linked-top")).toBe("link");
  expect(scanned.heldBack.get("nested-link")).toBe("link");
  expect(scanned.heldBack.get("huge-skill")).toBe("tooLarge");
  expect(scanned.heldBack.get("many-files")).toBe("tooManyFiles");
  if (process.platform !== "win32") {
    expect(scanned.heldBack.get("bad:name")).toBe("name");
  }
  if (clash) {
    expect(scanned.heldBack.get("CaseOne")).toBe("name");
    expect(scanned.heldBack.get("caseone")).toBe("name");
  }
});

test("unpackSkillBundle refuses tampered hashes, traversal paths, prefix conflicts, and case collisions", async () => {
  const frame = (header: object, payload: Buffer) => {
    const headerBuf = Buffer.from(JSON.stringify(header), "utf8");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(headerBuf.byteLength, 0);
    return gzipSync(Buffer.concat([len, headerBuf, payload]));
  };
  const body = Buffer.from("hello");
  const cases = [
    // Hash mismatch.
    frame(
      {
        protocol: SKILLS_SYNC_PROTOCOL,
        name: "bad-hash",
        version: [100, 0, ID_A],
        hash: HASH_1,
        files: [{ path: "SKILL.md", size: body.byteLength }],
      },
      body,
    ),
    // Path traversal.
    frame(
      {
        protocol: SKILLS_SYNC_PROTOCOL,
        name: "escape",
        version: [100, 0, ID_A],
        hash: HASH_1,
        files: [{ path: "../outside.txt", size: body.byteLength }],
      },
      body,
    ),
    // Case collision inside bundle.
    frame(
      {
        protocol: SKILLS_SYNC_PROTOCOL,
        name: "case-clash",
        version: [100, 0, ID_A],
        hash: HASH_1,
        files: [
          { path: "Notes.md", size: 1 },
          { path: "notes.md", size: 1 },
        ],
      },
      Buffer.from("ab"),
    ),
    // File/directory prefix conflict.
    frame(
      {
        protocol: SKILLS_SYNC_PROTOCOL,
        name: "prefix-clash",
        version: [100, 0, ID_A],
        hash: HASH_1,
        files: [
          { path: "a", size: 1 },
          { path: "a/b.txt", size: 1 },
        ],
      },
      Buffer.from("ab"),
    ),
  ];
  for (const wire of cases) {
    expect(await Effect.runPromise(unpackSkillBundle(wire, true))).toBeUndefined();
  }
});

test("applySkillBundle and removeSkillSafely refuse to overwrite or delete a skill edited locally since scan", async () => {
  const dir = await tempFolder("skills-sync-stale-guard");
  const sourceRoot = join(dir, "source");
  const targetRoot = join(dir, "target");
  await writeSkill(sourceRoot, "notes", "Incoming version.");
  await writeSkill(targetRoot, "notes", "Original local version.");

  const initialScan = await Effect.runPromise(scanSkillsFolder(targetRoot, {}));
  const expected = initialScan.present.get("notes");
  if (!expected) throw new Error("expected notes skill");

  // Edit target locally after scan.
  await writeSkill(targetRoot, "notes", "Fresh local edit after scan.");

  const packed = await Effect.runPromise(packSkillBundle(sourceRoot, "notes", [200, 0, ID_B]));
  if (!packed.ok) throw new Error("pack failed");
  const bundle = await Effect.runPromise(unpackSkillBundle(packed.gzipped, true));
  if (!bundle) throw new Error("unpack failed");

  const applied = await Effect.runPromise(
    applySkillBundle(targetRoot, bundle, { hash: expected.hash, stat: expected.stat }),
  );
  expect(applied).toEqual({ kind: "changedLocally" });
  expect(await readFile(join(targetRoot, "notes", "SKILL.md"), "utf8")).toContain(
    "Fresh local edit after scan.",
  );

  const removed = await Effect.runPromise(
    removeSkillSafely(targetRoot, "notes", { hash: expected.hash, stat: expected.stat }),
  );
  expect(removed).toBe("changedLocally");
  expect(await exists(join(targetRoot, "notes", "SKILL.md"))).toBe(true);
});

test("a save just before moving a skill aside survives both replacement and removal", async () => {
  const dir = await tempFolder("skills-sync-racing-save");
  const source = join(dir, "source");
  const root = join(dir, "skills");
  await writeSkill(source, "notes", "Incoming");
  const packed = await Effect.runPromise(packSkillBundle(source, "notes", [200, 0, ID_B]));
  if (!packed.ok) throw new Error("pack failed");
  const bundle = await Effect.runPromise(unpackSkillBundle(packed.gzipped, true));
  if (!bundle) throw new Error("unpack failed");

  const nativeRename = vi.mocked(rename).getMockImplementation() ?? rename;
  for (const operation of ["replace", "remove"]) {
    await writeSkill(root, "notes", "Original");
    const scanned = await Effect.runPromise(scanSkillsFolder(root, {}));
    const expected = scanned.present.get("notes");
    if (!expected) throw new Error("missing skill");
    vi.mocked(rename).mockImplementationOnce(async (from, to) => {
      await writeSkill(root, "notes", "Racing local save");
      await nativeRename(from, to);
    });
    const result = await Effect.runPromise(
      operation === "replace"
        ? applySkillBundle(root, bundle, expected).pipe(Effect.map((outcome) => outcome.kind))
        : removeSkillSafely(root, "notes", expected),
    );
    expect.soft(result, operation).toBe("changedLocally");
    if (result === "changedLocally") {
      expect(await readFile(join(root, "notes", "SKILL.md"), "utf8")).toContain(
        "Racing local save",
      );
    }
  }
});

// ━━ 3. Real HTTP routes security (paired computers only) ━━━━━━━━━━━━━━━━━━━━

it.live(
  "sync routes refuse unauthenticated callers, paired phones, oversized bodies, unsupported protocols, and Remote access off",
  () =>
    Effect.gen(function* () {
      const dir = yield* Effect.promise(() => tempFolder("skills-sync-routes"));
      const skillsRoot = join(dir, "skills");
      const mockSync = SkillsSync.of({
        view: Effect.succeed({ ok: true, enabled: true, unshared: [], heldBack: [] }),
        heard: () => Effect.void,
        setEnabled: () => Effect.succeed({ ok: true, enabled: true, unshared: [], heldBack: [] }),
        onActivity: Effect.void,
        soon: Effect.void,
        syncNow: Effect.void,
        handleManifest: () =>
          Effect.succeed({ kind: "ok", response: { protocol: SKILLS_SYNC_PROTOCOL, items: {} } }),
        handleGetItem: () => Effect.succeed({ kind: "notFound" }),
        handlePushItem: () => Effect.succeed({ kind: "ok", response: { applied: "applied" } }),
      });

      const { send, device, computerDevice, origin, devices, signed } = yield* listeningWith(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        mockSync,
      );
      const validManifest = JSON.stringify({ protocol: SKILLS_SYNC_PROTOCOL, items: {} });

      // Unauthenticated -> 404 NOT_PAIRED_HEADER.
      const unauth = yield* Effect.promise(() =>
        send("POST", COMPUTER_SKILLS_SYNC_MANIFEST_PATH, {}, validManifest),
      );
      expect(unauth.status).toBe(404);
      expect(saysNotPaired(unauth.headers)).toBe(true);

      // Shell bearer token cannot hit peer sync routes (falls through to page routes -> 404).
      const asShell = yield* Effect.promise(() =>
        send("POST", COMPUTER_SKILLS_SYNC_MANIFEST_PATH, signed, validManifest),
      );
      expect(asShell.status).toBe(404);

      // Paired phone (no computer ID) -> 403 on all sync routes.
      const phone = yield* device;
      const phoneHeaders = { cookie: phone.cookie, origin };
      expect(
        (yield* Effect.promise(() =>
          send("POST", COMPUTER_SKILLS_SYNC_MANIFEST_PATH, phoneHeaders, validManifest),
        )).status,
      ).toBe(403);
      expect(
        (yield* Effect.promise(() =>
          send("GET", `${COMPUTER_SKILLS_SYNC_ITEM_PATH}?name=foo`, phoneHeaders),
        )).status,
      ).toBe(403);
      expect(
        (yield* Effect.promise(() =>
          send("POST", COMPUTER_SKILLS_SYNC_ITEM_PATH, phoneHeaders, "bytes"),
        )).status,
      ).toBe(403);

      // Paired computer -> 200 on valid manifest, 409 on future protocol, 400 on oversized/bad body.
      const peer = yield* computerDevice(ID_A);
      const peerHeaders = { cookie: peer.cookie, origin };
      const ok = yield* Effect.promise(() =>
        send("POST", COMPUTER_SKILLS_SYNC_MANIFEST_PATH, peerHeaders, validManifest),
      );
      expect(ok.status).toBe(200);
      expect(JSON.parse(ok.body.toString("utf8"))).toEqual({
        protocol: SKILLS_SYNC_PROTOCOL,
        items: {},
      });

      const futureProtocol = yield* Effect.promise(() =>
        send(
          "POST",
          COMPUTER_SKILLS_SYNC_MANIFEST_PATH,
          peerHeaders,
          JSON.stringify({ protocol: 99, items: {}, futureField: true }),
        ),
      );
      expect(futureProtocol.status).toBe(409);

      const oversized = JSON.stringify({
        protocol: SKILLS_SYNC_PROTOCOL,
        items: {},
        pad: "x".repeat(SKILLS_SYNC_LIMITS.maxManifestBodyBytes),
      });
      expect(
        (yield* Effect.promise(() =>
          send("POST", COMPUTER_SKILLS_SYNC_MANIFEST_PATH, peerHeaders, oversized),
        )).status,
      ).toBe(400);

      // Remote access off -> 503.
      yield* Effect.orDie(devices.serve(false));
      expect(
        (yield* Effect.promise(() =>
          send("POST", COMPUTER_SKILLS_SYNC_MANIFEST_PATH, peerHeaders, validManifest),
        )).status,
      ).toBe(503);

      // Back on, then unpaired -> 404 NOT_PAIRED_HEADER.
      yield* Effect.orDie(devices.serve(true));
      yield* Effect.orDie(devices.unpair(peer.device.id));
      const afterUnpair = yield* Effect.promise(() =>
        send("POST", COMPUTER_SKILLS_SYNC_MANIFEST_PATH, peerHeaders, validManifest),
      );
      expect(afterUnpair.status).toBe(404);
      expect(saysNotPaired(afterUnpair.headers)).toBe(true);
      expect(skillsRoot.length).toBeGreaterThan(0);
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

// ━━ 4. Two-home and three-home real-route sync proof ━━━━━━━━━━━━━━━━━━━━━━━━

const noUpdates = RemoteUpdate.layerWith(Effect.succeed(0)).pipe(
  Layer.provideMerge(Updates.layerOff("0.0.0-test", false)),
  Layer.provide(
    Layer.succeed(UpdateDesk, {
      restart: Effect.die(new Error("no restart in skills sync test")),
    } as unknown as UpdateDesk["Service"]),
  ),
);

const noAgents = ComputerAgents.of({
  tool: () => Effect.succeed("unpaired"),
  follow: () => Effect.succeed("failed"),
});

/** Starts one lightweight real Matter HTTP peer (real Home, HomeFiles,
 * Devices, ThisComputer, Computers.layerWith, SkillsSync, listenedRoutes) on
 * temporary home and skills folders. When `withSync` is false, simulates an
 * older Matter release that answers `GET /computer` but lacks sync routes. */
const startPeer = (options: {
  readonly id: string;
  readonly name: string;
  readonly reach?: Reach;
  readonly withSync?: boolean;
  readonly corruptSyncFile?: boolean;
  readonly initialSync?: SkillsSyncRecord;
  /** Runs as each home file has been written, before its write returns. */
  readonly wrote?: (path: string) => Effect.Effect<void>;
}) =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder(`skills-peer-${options.name}`));
    const home = join(dir, "home");
    const skillsRoot = join(dir, "skills");
    const ui = join(dir, "ui");
    yield* Effect.promise(() => mkdir(home, { recursive: true }));
    yield* Effect.promise(() => mkdir(ui, { recursive: true }));
    yield* Effect.promise(() =>
      writeFile(
        join(home, "computer.json"),
        JSON.stringify({ id: options.id, name: options.name }),
      ),
    );
    if (options.corruptSyncFile) {
      yield* Effect.promise(() => writeFile(join(home, "skills-sync.json"), "{broken json"));
    } else if (options.initialSync) {
      yield* Effect.promise(() =>
        writeFile(join(home, "skills-sync.json"), JSON.stringify(options.initialSync)),
      );
    }

    const baseLayer = (options.reach ? Computers.layerWith(options.reach) : Computers.layer).pipe(
      Layer.provideMerge(noUpdates),
      Layer.provideMerge(
        Layer.mergeAll(
          Devices.layerWith(fakeTailscale(Effect.succeed(`${options.name}.example.ts.net`))),
          ThisComputer.layer,
          mainPoller,
        ),
      ),
      Layer.provideMerge(
        Layer.effect(
          HomeFiles,
          Effect.map(HomeFiles, (files) => ({
            ...files,
            write: (path, format, value) =>
              Effect.tap(
                files.write(path, format, value),
                () => options.wrote?.(path) ?? Effect.void,
              ),
          })),
        ).pipe(Layer.provide(HomeFiles.layer)),
      ),
      Layer.provideMerge(Home.layerTest(home)),
    );
    const fullLayer =
      options.withSync === false
        ? baseLayer
        : SkillsSync.layer(skillsRoot, {
            watch: options.initialSync !== undefined,
            background: false,
          }).pipe(Layer.provideMerge(baseLayer));

    const owned = yield* Layer.build(fullLayer);
    const devices = Context.get(owned, Devices);
    const computers = Context.get(owned, Computers);
    const sync = Option.getOrUndefined(Context.getOption(owned, SkillsSync));
    const personSkills = Context.get(
      yield* Layer.build(PersonSkills.layer(skillsRoot, ownSkillsIn(dir))),
      PersonSkills,
    );

    const secret = yield* StartSecret;
    const tickets = deviceTickets(Date.now);
    const routed = listenedRoutes(ui, secret, tickets, () => Effect.succeed(false)).pipe(
      Effect.provide(owned),
      Effect.provideService(ComputerAgents, noAgents),
      Effect.provideService(QuarkStates, {
        installed: Ref.makeUnsafe([]),
      } as unknown as QuarkStates["Service"]),
      Effect.provideService(Attachments, {
        copy: () => Effect.succeed(undefined),
      } as unknown as Attachments["Service"]),
    );
    const routes = yield* sync ? Effect.provideService(routed, SkillsSync, sync) : routed;
    const listener = yield* Effect.promise(() =>
      served(
        makeDoor(() => {}),
        undefined,
        routes,
        false,
        { devices },
      ),
    );
    yield* Effect.addFinalizer(() => Effect.promise(() => listener.close()));
    yield* devices.listening({ address: ADDRESS_PORT, door: listener.port, forward: true });
    yield* Effect.orDie(devices.serve(true));

    return {
      id: options.id,
      name: options.name,
      home,
      skillsRoot,
      port: listener.port,
      devices,
      computers,
      sync,
      personSkills,
    };
  });

it.live("a missing or reset skills folder does not share removals", () =>
  Effect.gen(function* () {
    const { sync, skillsRoot } = yield* startPeer({
      id: ID_A,
      name: "scan",
      initialSync: {
        setting: { enabled: true, version: [100, 0, ID_A] },
        items: { notes: { hash: HASH_1, version: [100, 0, ID_A] } },
      },
    });
    if (!sync) throw new Error("missing SkillsSync");
    const items = Effect.map(
      sync.handleManifest({ protocol: SKILLS_SYNC_PROTOCOL, items: {} }),
      (result) => {
        if (result.kind !== "ok") throw new Error(result.kind);
        return result.response.items;
      },
    );

    expect(yield* Effect.promise(() => exists(skillsRoot))).toBe(true);
    expect(yield* items).toEqual({});

    yield* Effect.promise(async () => {
      await writeSkill(skillsRoot, "notes", "First");
      await writeSkill(skillsRoot, "garden", "Second");
    });
    expect(Object.keys(yield* items).sort()).toEqual(["garden", "notes"]);
    yield* Effect.promise(async () => {
      await rm(join(skillsRoot, "notes"), { recursive: true });
      await rm(join(skillsRoot, "garden"), { recursive: true });
      await writeSkill(skillsRoot, "unrelated", "New");
    });
    expect(Object.keys(yield* items)).toEqual(["unrelated"]);

    yield* Effect.promise(() => rm(join(skillsRoot, "unrelated"), { recursive: true }));
    expect(yield* items).toMatchObject({ unrelated: { hash: null } });
  }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live("local and remote re-enabling both leave skills removed while off free to come back", () =>
  Effect.gen(function* () {
    const { sync, skillsRoot } = yield* startPeer({ id: ID_A, name: "resume" });
    if (!sync) throw new Error("missing SkillsSync");
    const request = { protocol: SKILLS_SYNC_PROTOCOL, items: {} };
    for (const remote of [false, true]) {
      yield* Effect.promise(() => writeSkill(skillsRoot, "notes", "Shared copy"));
      yield* Effect.orDie(sync.setEnabled(true));
      yield* Effect.orDie(sync.setEnabled(false));
      const off = yield* sync.handleManifest(request);
      if (off.kind !== "ok" || !off.response.setting) throw new Error("missing setting");
      yield* Effect.promise(() => rm(join(skillsRoot, "notes"), { recursive: true }));
      if (!remote) yield* Effect.orDie(sync.setEnabled(true));
      const resumed = yield* sync.handleManifest({
        ...request,
        ...(remote
          ? {
              setting: {
                enabled: true,
                version: nextVersion(Date.now(), ID_B, off.response.setting.version),
              },
            }
          : {}),
      });
      expect(resumed).toMatchObject({ kind: "ok", response: { setting: { enabled: true } } });
      if (resumed.kind !== "ok") throw new Error(resumed.kind);
      expect(resumed.response.items).toEqual({});
    }
  }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live(
  "a change is dated by its files, not by when Matter saw it, and an unchanged skill keeps its version",
  () =>
    Effect.gen(function* () {
      const { sync, skillsRoot } = yield* startPeer({ id: ID_A, name: "seed" });
      if (!sync) throw new Error("missing SkillsSync");
      const items = Effect.map(
        sync.handleManifest({ protocol: SKILLS_SYNC_PROTOCOL, items: {} }),
        (result) => {
          if (result.kind !== "ok") throw new Error(result.kind);
          return result.response.items;
        },
      );
      yield* Effect.promise(async () => {
        for (const name of ["edited", "backdated", "same"]) {
          await writeSkill(skillsRoot, name, "Original", { mtimeMs: 1_000 });
        }
      });
      yield* Effect.orDie(sync.setEnabled(true));
      const before = yield* items;
      yield* Effect.orDie(sync.setEnabled(false));
      yield* Effect.promise(async () => {
        await writeSkill(skillsRoot, "edited", "Offline change", { mtimeMs: 2_000 });
        await writeSkill(skillsRoot, "backdated", "Offline change", { mtimeMs: 500 });
        await writeSkill(skillsRoot, "same", "Original", { mtimeMs: 3_000 });
      });
      yield* Effect.orDie(sync.setEnabled(true));
      const after = yield* items;
      expect(after.edited?.version).toEqual([2_000, 0, ID_A]);
      expect(after.backdated?.version).toEqual([1_000, 1, ID_A]);
      expect(after.same).toEqual(before.same);
      // With sharing on, as when an agent wrote both while Matter was closed.
      yield* Effect.promise(async () => {
        await writeSkill(skillsRoot, "edited", "Changed while closed", { mtimeMs: 5_000 });
        await writeSkill(skillsRoot, "made", "Made while closed", { mtimeMs: 4_000 });
      });
      const reopened = yield* items;
      expect(reopened.edited?.version).toEqual([5_000, 0, ID_A]);
      expect(reopened.made?.version).toEqual([4_000, 0, ID_A]);
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

const pairPeers = (
  client: { computers: Computers["Service"] },
  server: { devices: Devices["Service"] },
) =>
  Effect.gen(function* () {
    const link = yield* Effect.orDie(server.devices.link("terminal", yes));
    yield* Effect.orDie(client.computers.add(link, CODE, null));
  });

it.live(
  "two homes sync both ways over a one-way pairing: switch travels, newer wins, executable bit holds, held-back skill stays local, and removals never return",
  () =>
    Effect.gen(function* () {
      const ports = new Map<string, number>();
      const reach: Reach = (origin) => {
        const host = new URL(origin).hostname;
        const port = ports.get(host);
        if (port === undefined) return new URL(origin);
        return new URL(`http://127.0.0.1:${port}`);
      };

      const studio = yield* startPeer({ id: ID_B, name: "studio", reach });
      ports.set("studio.example.ts.net", studio.port);
      const mac = yield* startPeer({ id: ID_A, name: "mac", reach });
      ports.set("mac.example.ts.net", mac.port);

      // One-way pairing only: Mac added Studio; Studio did NOT add Mac.
      yield* pairPeers(mac, studio);

      // Seed skills on both before enabling sharing.
      const now = Date.now();
      yield* Effect.promise(async () => {
        await writeSkill(studio.skillsRoot, "studio-only", "From Studio.", {
          mtimeMs: now - 120_000,
        });
        await writeSkill(studio.skillsRoot, "shared", "Studio newer copy.", {
          mtimeMs: now - 30_000,
        });
        await writeSkill(mac.skillsRoot, "mac-only", "From Mac.", {
          mtimeMs: now - 60_000,
          extra: { "scripts/run.sh": "#!/bin/sh\necho hi\n" },
          exec: ["scripts/run.sh"],
        });
        await writeSkill(mac.skillsRoot, "shared", "Mac older copy.", {
          mtimeMs: now - 90_000,
        });
        // A newly copied folder can still contain the oldest files.
        const copied = new Date();
        await utimes(join(mac.skillsRoot, "shared"), copied, copied);
        // Held-back symlinked skill on Mac.
        const outside = join(mac.home, "..", "outside-skill");
        await writeSkill(join(mac.home, ".."), "outside-skill", "Do not sync.");
        await symlink(outside, join(mac.skillsRoot, "linked-local"), "dir");
      });

      if (!mac.sync || !studio.sync) throw new Error("missing SkillsSync");
      // Fresh homes start off without writing skills-sync.json.
      expect(yield* Effect.promise(() => exists(join(mac.home, "skills-sync.json")))).toBe(false);
      expect(yield* Effect.promise(() => exists(join(studio.home, "skills-sync.json")))).toBe(
        false,
      );

      // Turn sharing ON on Mac alone; sync makes Studio follow and converges both ways.
      yield* Effect.orDie(mac.sync.setEnabled(true));
      yield* mac.sync.syncNow;

      expect(yield* studio.sync.view).toMatchObject({ ok: true, enabled: true });
      expect(yield* mac.sync.view).toEqual({
        ok: true,
        enabled: true,
        unshared: [],
        heldBack: [{ name: "linked-local", reason: "link" }],
      });

      // Both computers now hold studio-only, mac-only, and Studio's newer shared copy.
      expect(
        yield* Effect.promise(() =>
          readFile(join(mac.skillsRoot, "studio-only", "SKILL.md"), "utf8"),
        ),
      ).toContain("From Studio.");
      expect(
        yield* Effect.promise(() => readFile(join(mac.skillsRoot, "shared", "SKILL.md"), "utf8")),
      ).toContain("Studio newer copy.");
      expect(
        yield* Effect.promise(() =>
          readFile(join(studio.skillsRoot, "mac-only", "SKILL.md"), "utf8"),
        ),
      ).toContain("From Mac.");
      expect(
        yield* Effect.promise(() =>
          readFile(join(studio.skillsRoot, "mac-only", "scripts/run.sh"), "utf8"),
        ),
      ).toContain("echo hi");
      if (process.platform !== "win32") {
        const mode = (yield* Effect.promise(() =>
          stat(join(studio.skillsRoot, "mac-only", "scripts/run.sh")),
        )).mode;
        expect(mode & 0o100).toBe(0o100);
        // A permission change alone changes whether agents can run the script.
        yield* Effect.promise(() =>
          chmod(join(studio.skillsRoot, "mac-only", "scripts/run.sh"), 0o644),
        );
        yield* mac.sync.syncNow;
        const changed = yield* Effect.promise(() =>
          stat(join(mac.skillsRoot, "mac-only", "scripts/run.sh")),
        );
        expect(changed.mode & 0o100).toBe(0);
      }
      // Held-back symlink stayed on Mac and never copied to Studio.
      expect(yield* Effect.promise(() => exists(join(mac.skillsRoot, "linked-local")))).toBe(true);
      expect(yield* Effect.promise(() => exists(join(studio.skillsRoot, "linked-local")))).toBe(
        false,
      );

      // Remove `mac-only` through PersonSkills.remove on Mac -> Studio removes it and never brings it back.
      const listed = yield* Effect.orDie(mac.personSkills.yours);
      const macOnly = listed.find((s) => s.name === "mac-only");
      if (!macOnly) throw new Error("mac-only missing");
      yield* Effect.orDie(mac.personSkills.remove("mac-only", macOnly.revision));
      yield* mac.sync.onActivity;
      yield* mac.sync.syncNow;

      expect(yield* Effect.promise(() => exists(join(studio.skillsRoot, "mac-only")))).toBe(false);
      // Sync again: removal stays gone.
      yield* mac.sync.syncNow;
      expect(yield* Effect.promise(() => exists(join(mac.skillsRoot, "mac-only")))).toBe(false);
      expect(yield* Effect.promise(() => exists(join(studio.skillsRoot, "mac-only")))).toBe(false);

      // Recreating `mac-only` on Studio revives it on Mac.
      yield* Effect.promise(() => writeSkill(studio.skillsRoot, "mac-only", "Revived on Studio."));
      yield* mac.sync.syncNow;
      expect(
        yield* Effect.promise(() => readFile(join(mac.skillsRoot, "mac-only", "SKILL.md"), "utf8")),
      ).toContain("Revived on Studio.");

      // Editing `shared` on Mac with an older file mtime (like extracting a zip
      // or switching Git branches) still mints a newer HLC version and wins on Studio.
      yield* Effect.promise(() =>
        writeSkill(mac.skillsRoot, "shared", "Zip-extracted edit with old mtime.", {
          mtimeMs: now - 3_600_000,
        }),
      );
      yield* mac.sync.syncNow;
      expect(
        yield* Effect.promise(() =>
          readFile(join(studio.skillsRoot, "shared", "SKILL.md"), "utf8"),
        ),
      ).toContain("Zip-extracted edit with old mtime.");

      // A formerly shared skill that has become local-only must not
      // delete the peer's copy when removed here.
      yield* Effect.promise(() =>
        writeFile(
          join(mac.skillsRoot, "shared", "large"),
          Buffer.alloc(SKILLS_SYNC_LIMITS.maxSkillBytes + 1),
        ),
      );
      yield* mac.sync.onActivity;
      expect(yield* mac.sync.view).toMatchObject({
        heldBack: expect.arrayContaining([{ name: "shared", reason: "tooLarge" }]),
      });
      const held = (yield* Effect.orDie(mac.personSkills.yours)).find(
        (skill) => skill.name === "shared",
      );
      if (!held) throw new Error("Missing local skill");
      yield* Effect.orDie(mac.personSkills.remove(held.name, held.revision));
      yield* mac.sync.onActivity;
      yield* mac.sync.syncNow;
      expect(
        yield* Effect.promise(() =>
          readFile(join(studio.skillsRoot, "shared", "SKILL.md"), "utf8"),
        ),
      ).toContain("Zip-extracted edit");

      // Turning sharing OFF on Studio propagates to Mac on next connect and leaves all files intact.
      yield* Effect.orDie(studio.sync.setEnabled(false));
      yield* mac.sync.syncNow;
      expect(yield* mac.sync.view).toEqual({
        ok: true,
        enabled: false,
        unshared: [],
        heldBack: [],
      });
      expect(
        yield* Effect.promise(() => exists(join(mac.skillsRoot, "studio-only", "SKILL.md"))),
      ).toBe(true);
      expect(
        yield* Effect.promise(() => exists(join(studio.skillsRoot, "studio-only", "SKILL.md"))),
      ).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live(
  "a skill kept on one computer leaves the others, never comes from them, and is shared again on request",
  () =>
    Effect.gen(function* () {
      const ports = new Map<string, number>();
      const reach: Reach = (origin) => {
        const port = ports.get(new URL(origin).hostname);
        return port === undefined ? new URL(origin) : new URL(`http://127.0.0.1:${port}`);
      };
      const studio = yield* startPeer({ id: ID_B, name: "studio", reach });
      ports.set("studio.example.ts.net", studio.port);
      const mac = yield* startPeer({ id: ID_A, name: "mac", reach });
      yield* pairPeers(mac, studio);
      const macSync = mac.sync;
      if (!macSync || !studio.sync) throw new Error("missing SkillsSync");
      const there = (name: string) =>
        Effect.promise(() => exists(join(studio.skillsRoot, name, "SKILL.md")));
      const keep = (name: string, on: boolean) =>
        Effect.orDie(mac.personSkills.change(name, { kind: "onlyHere", on })).pipe(
          Effect.andThen(macSync.syncNow),
        );

      yield* Effect.promise(() => writeSkill(mac.skillsRoot, "work", "For work."));
      yield* Effect.promise(() => writeSkill(mac.skillsRoot, "home", "For home."));
      yield* Effect.orDie(macSync.setEnabled(true));
      // Made to stay here, it never leaves.
      yield* Effect.orDie(
        mac.personSkills.change("client", { kind: "create", description: "One", onlyHere: true }),
      );
      yield* macSync.syncNow;
      expect([yield* there("work"), yield* there("home"), yield* there("client")]).toEqual([
        true,
        true,
        false,
      ]);

      yield* keep("work", true);
      expect(yield* macSync.view).toMatchObject({
        heldBack: [
          { name: "client", reason: "onlyHere" },
          { name: "work", reason: "onlyHere" },
        ],
      });
      expect([yield* there("work"), yield* there("home")]).toEqual([false, true]);

      // One of the same name made there later leaves this one alone.
      yield* Effect.promise(() => writeSkill(studio.skillsRoot, "work", "Another."));
      yield* studio.sync.onActivity;
      yield* macSync.syncNow;
      const body = (root: string) =>
        Effect.promise(() => readFile(join(root, "work", "SKILL.md"), "utf8"));
      expect(yield* body(mac.skillsRoot)).toContain("For work.");
      expect(yield* body(studio.skillsRoot)).toContain("Another.");
      yield* Effect.promise(() => rm(join(studio.skillsRoot, "work"), { recursive: true }));
      yield* studio.sync.onActivity;

      yield* keep("client", false);
      expect(yield* there("client")).toBe(true);
      // Its removal there is newer than this copy's files, which still go there.
      yield* keep("work", false);
      expect(yield* body(mac.skillsRoot)).toContain("For work.");
      expect(yield* body(studio.skillsRoot)).toContain("For work.");
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live(
  "three computers A-B-C converge without relaying: changes and removals pass from A through B to C and back",
  () =>
    Effect.gen(function* () {
      const ports = new Map<string, number>();
      const reach: Reach = (origin) => {
        const port = ports.get(new URL(origin).hostname);
        return port === undefined ? new URL(origin) : new URL(`http://127.0.0.1:${port}`);
      };

      const c = yield* startPeer({ id: ID_C, name: "linux", reach });
      ports.set("linux.example.ts.net", c.port);
      const b = yield* startPeer({ id: ID_B, name: "studio", reach });
      ports.set("studio.example.ts.net", b.port);
      const a = yield* startPeer({ id: ID_A, name: "mac", reach });
      ports.set("mac.example.ts.net", a.port);

      // A knows B, B knows C, A does NOT know C.
      yield* pairPeers(a, b);
      yield* pairPeers(b, c);

      if (!a.sync || !b.sync || !c.sync) throw new Error("missing SkillsSync");
      yield* Effect.promise(() => writeSkill(a.skillsRoot, "chain-skill", "Created on A."));
      yield* Effect.orDie(a.sync.setEnabled(true));
      yield* a.sync.syncNow;
      yield* b.sync.syncNow;

      expect(yield* c.sync.view).toMatchObject({ ok: true, enabled: true });
      expect(
        yield* Effect.promise(() =>
          readFile(join(c.skillsRoot, "chain-skill", "SKILL.md"), "utf8"),
        ),
      ).toContain("Created on A.");

      // Remove on C -> B syncs with C -> A syncs with B -> A deletes it too.
      const cListed = yield* Effect.orDie(c.personSkills.yours);
      const target = cListed.find((s) => s.name === "chain-skill");
      if (!target) throw new Error("chain-skill missing on C");
      yield* Effect.orDie(c.personSkills.remove("chain-skill", target.revision));
      yield* c.sync.onActivity;
      yield* b.sync.syncNow;
      yield* a.sync.syncNow;

      expect(yield* Effect.promise(() => exists(join(b.skillsRoot, "chain-skill")))).toBe(false);
      expect(yield* Effect.promise(() => exists(join(a.skillsRoot, "chain-skill")))).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live.skipIf(process.platform === "win32")(
  "a skill that becomes a link as another computer's list is read stays, and is said to be held back",
  () =>
    Effect.gen(function* () {
      const swap: { now?: Effect.Effect<void> } = {};
      const peer = yield* startPeer({
        id: ID_A,
        name: "mac",
        wrote: () => Effect.suspend(() => swap.now ?? Effect.void),
      });
      if (!peer.sync) throw new Error("missing SkillsSync");
      const draft = join(peer.skillsRoot, "draft");
      const elsewhere = join(peer.home, "draft");
      yield* Effect.promise(() => writeSkill(peer.skillsRoot, "draft", "Mine."));
      yield* Effect.orDie(peer.sync.setEnabled(true));

      // Another skill makes the list's own scan save: the draft becomes a
      // link after it was looked at, before its removal is applied.
      yield* Effect.promise(() => writeSkill(peer.skillsRoot, "other", "New."));
      swap.now = Effect.promise(async () => {
        swap.now = undefined;
        await rename(draft, elsewhere);
        await symlink(elsewhere, draft);
      });
      const answered = yield* peer.sync.handleManifest({
        protocol: SKILLS_SYNC_PROTOCOL,
        items: { draft: { hash: null, version: [Date.now() + 1_000, 0, ID_B] } },
      });

      expect(swap.now).toBeUndefined();
      if (answered.kind !== "ok") throw new Error(`answered ${answered.kind}`);
      expect(answered.response.heldBack).toEqual(["draft"]);
      expect(Object.keys(answered.response.items)).toEqual(["other"]);
      expect(yield* peer.sync.view).toMatchObject({
        heldBack: [{ name: "draft", reason: "link" }],
      });
      expect(yield* Effect.promise(() => readFile(join(draft, "SKILL.md"), "utf8"))).toContain(
        "Mine.",
      );
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live(
  "an older Matter without sync routes reads as needsUpdate, while an unreachable computer is not listed, and a corrupt sync file pauses safely",
  () =>
    Effect.gen(function* () {
      const ports = new Map<string, number>();
      const reach: Reach = (origin) => {
        const port = ports.get(new URL(origin).hostname);
        return port === undefined ? new URL(origin) : new URL(`http://127.0.0.1:${port}`);
      };

      const older = yield* startPeer({ id: ID_B, name: "old-mac", reach, withSync: false });
      ports.set("old-mac.example.ts.net", older.port);
      const away = yield* startPeer({ id: ID_C, name: "sleeping", reach });
      ports.set("sleeping.example.ts.net", away.port);
      const mac = yield* startPeer({ id: ID_A, name: "mac", reach });
      ports.set("mac.example.ts.net", mac.port);

      yield* pairPeers(mac, older);
      yield* pairPeers(mac, away);
      // Put `sleeping` away by turning off its Remote access (answers 503).
      yield* Effect.orDie(away.devices.serve(false));

      if (!mac.sync) throw new Error("missing SkillsSync");
      yield* Effect.orDie(mac.sync.setEnabled(true));
      yield* mac.sync.syncNow;

      const view = yield* mac.sync.view;
      expect(view).toEqual({
        ok: true,
        enabled: true,
        unshared: [{ id: ID_B, name: "old-mac", reason: "needsUpdate" }],
        heldBack: [],
      });

      // Unreadable skills-sync.json pauses sharing and refuses writes.
      const broken = yield* startPeer({
        id: "44444444-4444-4444-8444-444444444444",
        name: "broken",
        corruptSyncFile: true,
      });
      if (!broken.sync) throw new Error("missing broken sync");
      const brokenView = yield* broken.sync.view;
      expect(brokenView.ok).toBe(false);
      if (!brokenView.ok) expect(brokenView.problem.code).toBe("SKILLS_SYNC_UNREADABLE");
      const failed = yield* Effect.flip(broken.sync.setEnabled(true));
      expect(failed.code).toBe("SKILLS_SYNC_UNREADABLE");
      expect(
        yield* Effect.promise(() => readFile(join(broken.home, "skills-sync.json"), "utf8")),
      ).toBe("{broken json");
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);
