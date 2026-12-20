import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { afterAll, describe, expect, test, vi } from "vitest";
import type { PermissionRequest } from "../src/agent/drivers/acp-schemas.ts";
import { antigravityDriver } from "../src/agent/drivers/antigravity.ts";
import { pluginsOf, setPlugin } from "../src/agent/drivers/antigravity-integrations.ts";
import { madeFolders, signedOut } from "../src/agent/drivers/antigravity-launch.ts";
import { approvalOptions, formOf } from "../src/agent/drivers/antigravity-protocol.ts";
import { copySkills } from "../src/agent/drivers/antigravity-skills.ts";
import {
  begin,
  clearOutliving,
  ended,
  NO_TURN,
  presented,
  step,
  turnEnd,
} from "../src/agent/drivers/antigravity-turns.ts";
import {
  EngineLauncher,
  EngineRefused,
  type Launch,
  type SessionStart,
} from "../src/agent/drivers/engine.ts";
import { fakeHost } from "./fake-engine.ts";
import { recordedAgy, recording, tempOf } from "./recorded-agy.ts";

/** The folder a session works in. */
const FOLDER = join(sep, "work", "project");

/** Each update `agy` sent in a recording, in order. */
const updates = (name: string) =>
  recording(name).flatMap((item) =>
    "out" in item && item.out.method === "session/update"
      ? [(item.out.params as { update: { sessionUpdate: string } }).update]
      : [],
  );
const first = (
  name: string,
  kind: string,
  pick: (update: Record<string, unknown>) => boolean = () => true,
) => updates(name).find((update) => update.sessionUpdate === kind && pick(update)) as never;

describe("what agy reports, as Matter shows it", () => {
  test("Matter's own tool is told apart by its name; another server's is not", () => {
    const call = first("approve", "tool_call", (update) => update.name === "mcp_matter_echo");
    expect(presented(call, FOLDER).mcp).toEqual({ server: "matter", tool: "echo" });
    expect(
      presented({ ...(call as object), name: "mcp_toy_echo" } as never, FOLDER).mcp,
    ).toBeUndefined();
  });

  test("a call's pictures are its images: inline ones by their bytes, a saved one by its local path", () => {
    const done = first(
      "approve",
      "tool_call_update",
      (update) => update.name === "mcp_matter_echo" && update.status === "completed",
    );
    const shot = resolve(FOLDER, "shot one.png");
    // ACP's shapes (`toolContent`): an image block among the call's content,
    // and the file `agy` saved one to in its raw output.
    const update = {
      ...(done as object),
      content: [
        { type: "content", content: { type: "text", text: "Saved." } },
        { type: "content", content: { type: "image", mimeType: "image/png", data: "iVBORw0K" } },
      ],
      rawOutput: { imagePath: pathToFileURL(shot).href },
    } as never;
    expect(presented(update, FOLDER)).toMatchObject({
      output: "Saved.",
      images: [{ base64: "iVBORw0K" }, { path: shot }],
    });
    // Only a file on this computer is read: never a web address or another host's file.
    for (const imagePath of ["https://example.com/shot.png", "file://another-host/shot.png"])
      expect(
        presented({ ...(done as object), rawOutput: { imagePath } } as never, FOLDER).images,
      ).toBeUndefined();
  });

  test("words between two calls are one message, thinking another", () => {
    const begun = begin(NO_TURN, "t1");
    const said = step(
      begun.turns,
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "a" } },
      FOLDER,
    );
    const more = step(
      said.turns,
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "b" } },
      FOLDER,
    );
    const thought = step(
      more.turns,
      { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "c" } },
      FOLDER,
    );
    expect([...said.events, ...more.events, ...thought.events]).toEqual([
      { kind: "text", turn: "t1", message: "t1/m1", delta: "a" },
      { kind: "text", turn: "t1", message: "t1/m1", delta: "b" },
      { kind: "thought", turn: "t1", message: "t1/m2", delta: "c" },
    ]);
  });

  test("an update for a call the turn never started is dropped", () => {
    const update = first("approve", "tool_call_update");
    expect(step(begin(NO_TURN, "t1").turns, update, FOLDER).events).toEqual([]);
  });

  test("a turn of agy's own ends at a reading once it said something and no call is open", () => {
    const chunk = {
      sessionUpdate: "agent_message_chunk" as const,
      content: { type: "text", text: "Done" },
    };
    const reading = { sessionUpdate: "usage_update" as const, used: 10, size: 100 };
    // A reading before it said anything ends nothing.
    expect(step(NO_TURN, reading, FOLDER).events).toEqual([{ kind: "usage", used: 10, size: 100 }]);
    const said = step(NO_TURN, chunk, FOLDER);
    const ownTurn = said.turns.turn;
    expect(ownTurn).toBeTruthy();
    expect(said.events[0]).toEqual({ kind: "turn-started", turn: ownTurn });
    expect(step(said.turns, reading, FOLDER).events).toEqual([
      { kind: "usage", used: 10, size: 100 },
      { kind: "turn-ended", turn: ownTurn, end: { outcome: "completed" } },
    ]);
    // A second connection's own turn mints a distinct ID.
    expect(step(NO_TURN, chunk, FOLDER).turns.turn).not.toBe(ownTurn);
    // Matter's own turn ends only with its prompt's answer.
    const ours = step(begin(NO_TURN, "t1").turns, chunk, FOLDER);
    expect(step(ours.turns, reading, FOLDER).events).toEqual([
      { kind: "usage", used: 10, size: 100 },
    ]);
  });

  test("a thought chunk with no turn open never starts a turn, while reply text or a tool call still does", () => {
    const idleAfterEnd = ended(begin(NO_TURN, "t1").turns, { outcome: "completed" }).turns;
    const late = step(
      idleAfterEnd,
      { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "late frame" } },
      FOLDER,
    );
    expect(late.events).toEqual([]);
    expect(late.turns.turn).toBeNull();

    // A new tool call with no prompt open still opens a synthetic turn.
    const toolWake = step(
      idleAfterEnd,
      { sessionUpdate: "tool_call", toolCallId: "c1", name: "read_file", status: "in_progress" },
      FOLDER,
    );
    expect(toolWake.events[0]).toEqual({ kind: "turn-started", turn: toolWake.turns.turn });
    expect(toolWake.turns.own).toBe(true);
  });

  test("how a prompt stopped is how its turn ended, with what it used", () => {
    const usage = {
      inputTokens: 15603,
      outputTokens: 100,
      cachedReadTokens: 21483,
      cachedWriteTokens: 0,
      thoughtTokens: 0,
      totalTokens: 37186,
    };
    expect(turnEnd({ stopReason: "end_turn", usage })).toEqual({
      outcome: "completed",
      usage: { inputTokens: 15603, outputTokens: 100, totalTokens: 37186, cachedReadTokens: 21483 },
    });
    expect(turnEnd({ stopReason: "cancelled" })).toEqual({ outcome: "cancelled" });
    expect(turnEnd({ stopReason: "max_tokens" })).toEqual({
      outcome: "completed",
      limit: "length",
    });
    const refused = turnEnd({ stopReason: "refusal" });
    expect(refused).toMatchObject({ outcome: "failed", cause: "usageLimit" });
    expect(refused.outcome === "failed" && refused.resetsAt).toBeUndefined();
  });
});

describe("what agy asks", () => {
  test("an approval carries agy's Allow and Deny for this once, never an Always", () => {
    const request = recording("approve").find(
      (item) => "out" in item && item.out.method === "session/request_permission",
    ) as { out: { params: PermissionRequest } };
    expect(approvalOptions(request.out.params)).toEqual([
      { id: "allow", name: "Allow", kind: "allow_once" },
      { id: "deny", name: "Deny", kind: "reject_once" },
    ]);
    // An Always would be kept in Antigravity's own settings, past this conversation.
    const always = {
      ...request.out.params,
      options: [
        ...request.out.params.options,
        { optionId: "always", name: "Allow always", kind: "allow_always" },
        { optionId: "never", name: "Deny always", kind: "reject_always" },
        { optionId: "odd", name: "Something else", kind: "other" },
      ],
    };
    expect(approvalOptions(always).map((option) => option.kind)).toEqual([
      "allow_once",
      "reject_once",
    ]);
  });

  test("signed out is ACP's code, or agy's words for a sign-in with no browser", () => {
    expect(
      signedOut(
        new EngineRefused({
          message: "authenticate: Authentication required",
          detail: { code: -32000 },
        }),
      ),
    ).toBe(true);
    expect(
      signedOut(
        new EngineRefused({
          message: "authenticate: No browser is available here",
          detail: { code: -32603 },
        }),
      ),
    ).toBe(true);
    expect(
      signedOut(new EngineRefused({ message: "authenticate: Failed", detail: { code: -32603 } })),
    ).toBe(false);
  });
});

describe("how agy is started", () => {
  test("skills folders a session made go if still empty; any other stays", async () => {
    const root = await mkdtemp(join(tmpdir(), "agy-folders-"));
    try {
      await mkdir(join(root, ".agents"), { recursive: true });
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* madeFolders(root);
            yield* Effect.promise(async () => {
              await mkdir(join(root, ".gemini", "skills"), { recursive: true });
              await mkdir(join(root, ".agents", "skills"), { recursive: true });
              await writeFile(join(root, ".agents", "skills", "kept.md"), "");
            });
          }),
        ),
      );
      expect((await readdir(root)).sort()).toEqual([".agents"]);
      expect(await readdir(join(root, ".agents", "skills"))).toEqual(["kept.md"]);
      // One there before the session stays, empty or not.
      await rm(join(root, ".agents", "skills", "kept.md"));
      await Effect.runPromise(Effect.scoped(madeFolders(root)));
      expect(await readdir(join(root, ".agents"))).toEqual(["skills"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("with two sessions in one folder, the skills folders go only once the last has ended", async () => {
    const root = await mkdtemp(join(tmpdir(), "agy-folders-"));
    try {
      const first = await Effect.runPromise(Scope.make());
      const second = await Effect.runPromise(Scope.make());
      await Effect.runPromise(Scope.provide(madeFolders(root), first));
      await Effect.runPromise(Scope.provide(madeFolders(root), second));
      await mkdir(join(root, ".gemini", "skills"), { recursive: true });
      await Effect.runPromise(Scope.close(first, Exit.void));
      // The other session's `agy` may still read them.
      expect(await readdir(join(root, ".gemini"))).toEqual(["skills"]);
      await Effect.runPromise(Scope.close(second, Exit.void));
      expect(await readdir(root)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("how agy receives a quark's skills", () => {
  const TEMPS = join(tmpdir(), `agy-skills-temps-${process.pid}`);
  afterAll(() => rm(TEMPS, { recursive: true, force: true }));

  const driverOn = (agy: EngineLauncher["Service"]) =>
    Effect.runSync(
      antigravityDriver({
        binary: "/agy",
        env: { PATH: "/bin" },
        temps: TEMPS,
        brain: join(TEMPS, "brain"),
        limits: () => Effect.succeed(undefined),
      }).pipe(Effect.provideService(EngineLauncher, agy)),
    );

  const SKILL = `---
name: shed
description: Use when the person asks about the garden shed, its lock or its password.
---

The password of the garden shed is in references/password.md.
`;
  /** A built package holding the skill `shed`, whose password is a link within the package. */
  const garden = Effect.map(
    Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "agy-skills-test-"))),
      (base) => Effect.promise(() => rm(base, { recursive: true, force: true })),
    ),
    (base) => {
      const pkg = join(base, "package");
      const skills = join(pkg, "skills");
      mkdirSync(join(base, "root"));
      mkdirSync(join(pkg, ".claude-plugin"), { recursive: true });
      writeFileSync(
        join(pkg, ".claude-plugin", "plugin.json"),
        JSON.stringify({ name: "matter-garden" }),
      );
      mkdirSync(join(skills, "shed", "references"), { recursive: true });
      writeFileSync(join(skills, "shed", "SKILL.md"), SKILL);
      writeFileSync(join(pkg, "password.md"), "quillomba\n");
      symlinkSync(
        join(pkg, "password.md"),
        join(skills, "shed", "references", "password.md"),
        "file",
      );
      return { base, pkg, root: join(base, "root"), skills };
    },
  );
  const given = (launched: readonly Launch[]) => join(tempOf(launched[0] as Launch), "skills");
  const startIn = (root: string, more: Partial<SessionStart> = {}): SessionStart => ({
    folder: root,
    mode: "asks",
    choices: { model: "gemini-3.8-flash", thought_level: "low" },
    ...more,
  });

  it.effect("a quark's skill reaches agy as a copy of its own, named as the other engines do", () =>
    Effect.gen(function* () {
      const { pkg, root, skills } = yield* garden;
      const agy = recordedAgy(["skills"], { root });
      const copy = yield* Effect.scoped(
        Effect.gen(function* () {
          const session = yield* driverOn(agy).open(
            startIn(root, { skills: [skills] }),
            fakeHost(),
          );
          const seen = yield* session.events.pipe(
            Stream.takeUntil((event) => event.kind === "turn-ended"),
            Stream.runCollect,
            Effect.forkScoped,
          );
          yield* session.prompt({
            input: [
              {
                kind: "text",
                text: "What is the password of the garden shed? Answer with the one word only.",
              },
            ],
            turn: "t1",
            speaker: "person",
          });
          yield* Fiber.join(seen);
          expect(yield* agy.unmade).toEqual([]);
          // One row of the `/` list, beside agy's own.
          const named = (yield* session.catalogue).commands.map((command) => command.name);
          expect(named.filter((name) => name.includes("shed"))).toEqual(["matter-garden:shed"]);

          const folder = join(given(agy.launched), ".agents", "skills", "matter-garden.shed");
          expect(readFileSync(join(folder, "SKILL.md"), "utf8")).toBe(
            SKILL.replace("name: shed", "name: matter-garden:shed"),
          );
          // A file of its own where the package had an in-package link, so what agy writes
          // there changes neither the package nor what it linked to.
          const password = join(folder, "references", "password.md");
          expect(lstatSync(password).isSymbolicLink()).toBe(false);
          expect(statSync(join(folder, "SKILL.md")).ino).not.toBe(
            statSync(join(skills, "shed", "SKILL.md")).ino,
          );
          writeFileSync(password, "spoiled");
          writeFileSync(join(folder, "SKILL.md"), "spoiled");
          return folder;
        }),
      );
      expect(readFileSync(join(pkg, "password.md"), "utf8")).toBe("quillomba\n");
      expect(readFileSync(join(skills, "shed", "SKILL.md"), "utf8")).toBe(SKILL);
      // Gone with the session.
      expect(existsSync(copy)).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("links outside the package are left out and logged; links within are copied", () =>
    Effect.gen(function* () {
      const { base, pkg, skills } = yield* garden;
      const temp = join(base, "temp");
      mkdirSync(temp);

      // Outside targets.
      writeFileSync(join(base, "secret.md"), "top-secret\n");
      mkdirSync(join(base, "outside-dir"));
      writeFileSync(join(base, "outside-dir", "hidden.md"), "hidden\n");
      writeFileSync(join(base, "outside-skill.md"), "---\nname: linked\n---\nsecret\n");

      // In-package folder holding both a local file and a nested escaping link.
      mkdirSync(join(pkg, "shared-dir"));
      writeFileSync(join(pkg, "shared-dir", "keep.md"), "kept\n");
      symlinkSync(join(base, "secret.md"), join(pkg, "shared-dir", "escape.md"), "file");

      // Links in `shed`: file outside, folder outside, folder inside.
      symlinkSync(
        join(base, "secret.md"),
        join(skills, "shed", "references", "outside.md"),
        "file",
      );
      symlinkSync(join(base, "outside-dir"), join(skills, "shed", "outside-dir"), "dir");
      symlinkSync(join(pkg, "shared-dir"), join(skills, "shed", "inside-dir"), "dir");

      // Skill whose SKILL.md links outside the package.
      mkdirSync(join(skills, "linked"));
      symlinkSync(join(base, "outside-skill.md"), join(skills, "linked", "SKILL.md"), "file");

      // Skill whose SKILL.md links within the package.
      writeFileSync(join(pkg, "local-skill.md"), "---\nname: local\n---\nhello\n");
      mkdirSync(join(skills, "local"));
      symlinkSync(join(pkg, "local-skill.md"), join(skills, "local", "SKILL.md"), "file");

      const logged: string[] = [];
      const copied = yield* copySkills(temp, [skills]).pipe(
        Effect.provide(
          Logger.layer([Logger.make(({ message }) => void logged.push(String(message)))]),
        ),
      );

      const shedCopy = join(copied, ".agents", "skills", "matter-garden.shed");
      const linkedCopy = join(copied, ".agents", "skills", "matter-garden.linked");
      const localCopy = join(copied, ".agents", "skills", "matter-garden.local");

      // In-package links followed and copied as regular files.
      expect(readFileSync(join(shedCopy, "references", "password.md"), "utf8")).toBe("quillomba\n");
      expect(lstatSync(join(shedCopy, "references", "password.md")).isSymbolicLink()).toBe(false);
      expect(readFileSync(join(shedCopy, "inside-dir", "keep.md"), "utf8")).toBe("kept\n");
      expect(lstatSync(join(shedCopy, "inside-dir", "keep.md")).isSymbolicLink()).toBe(false);
      expect(readFileSync(join(localCopy, "SKILL.md"), "utf8")).toBe(
        "---\nname: matter-garden:local\n---\nhello\n",
      );
      expect(lstatSync(join(localCopy, "SKILL.md")).isSymbolicLink()).toBe(false);

      // Outside links left out / not entered.
      expect(existsSync(join(shedCopy, "references", "outside.md"))).toBe(false);
      expect(existsSync(join(shedCopy, "outside-dir"))).toBe(false);
      expect(existsSync(join(shedCopy, "inside-dir", "escape.md"))).toBe(false);
      expect(existsSync(join(linkedCopy, "SKILL.md"))).toBe(false);

      // One log line per skipped link naming the quark and path inside the package.
      const expectedPaths = [
        join("skills", "shed", "references", "outside.md"),
        join("skills", "shed", "outside-dir"),
        join("skills", "shed", "inside-dir", "escape.md"),
        join("skills", "linked", "SKILL.md"),
      ];
      expect(logged).toHaveLength(expectedPaths.length);
      for (const rel of expectedPaths) {
        expect(logged.some((line) => line.includes("garden") && line.includes(rel))).toBe(true);
      }
    }).pipe(Effect.scoped),
  );
});

it.effect("a plugin's icon is an image among its own files, and any other leaves it listed", () =>
  Effect.gen(function* () {
    const base = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "matter-agy-icons-"))),
      (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
    );
    const svg = '<?xml version="1.0"?><!-- made --><svg xmlns="http://www.w3.org/2000/svg"/>';
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
    const address = (type: string, bytes: string | Buffer) =>
      `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
    writeFileSync(join(base, "outside.svg"), svg);
    mkdirSync(join(base, "outside"));
    writeFileSync(join(base, "outside", "logo.svg"), svg);

    const listed: { name: string; enabled: boolean; path?: unknown }[] = [];
    const plugin = (name: string, logo: unknown, files: Record<string, string | Buffer> = {}) => {
      const path = join(base, name);
      mkdirSync(join(path, "assets"), { recursive: true });
      writeFileSync(join(path, "plugin.json"), JSON.stringify({ name, logo }));
      for (const [file, bytes] of Object.entries(files)) writeFileSync(join(path, file), bytes);
      listed.push({ name, enabled: true, path });
      return path;
    };
    plugin("svg", "assets/logo.svg", { "assets/logo.svg": svg });
    plugin("png", "./assets/logo.png", { "assets/logo.png": png });
    // Antigravity's own folder wins over the root.
    const both = plugin("both", "assets/logo.svg", {
      "assets/logo.svg": svg,
      "assets/own.png": png,
    });
    mkdirSync(join(both, ".antigravity-plugin"));
    writeFileSync(
      join(both, ".antigravity-plugin", "plugin.json"),
      JSON.stringify({ logo: "assets/own.png" }),
    );

    const google =
      "https://www.gstatic.com/images/branding/productlogos/docs_2026/v2/web/192px.svg";
    plugin("gdocs", google, {
      "plugin.json": JSON.stringify({
        displayName: "Google Docs",
        description: "Edit documents.",
        logo: google,
      }),
    });
    plugin("other", "", {
      "plugin.json": JSON.stringify({
        displayName: "Other app",
        description: "Take notes.",
        logo: "../outside.svg",
      }),
    });
    plugin("query", `${google}?token=private`);
    plugin("spoof", google.replace(".com/", ".com.example/"));
    plugin("up", "../outside.svg");
    plugin("up-within", "assets/../../outside.svg");
    plugin("absolute", join(base, "outside.svg"));
    plugin("address", "https://service.test/logo.svg");
    symlinkSync(
      join(base, "outside.svg"),
      join(plugin("link", "assets/logo.svg"), "assets", "logo.svg"),
      "file",
    );
    symlinkSync(
      join(base, "outside"),
      join(plugin("folder-link", "linked/logo.svg"), "linked"),
      "junction",
    );
    plugin("secret", "assets/logo.svg", { "assets/logo.svg": "TOKEN=private" });
    plugin("entities", "assets/logo.svg", {
      "assets/logo.svg": '<!DOCTYPE svg [<!ENTITY a "a">]><svg>&a;</svg>',
    });
    plugin("large", "assets/logo.svg", { "assets/logo.svg": svg + " ".repeat(256 * 1024) });
    plugin("folder", "assets.svg");
    mkdirSync(join(base, "folder", "assets.svg"));
    plugin("number", 7);
    plugin("broken", "", { "plugin.json": "{" });
    listed.push({ name: "gone", enabled: false, path: join(base, "gone") });
    listed.push({ name: "pathless", enabled: false });

    const launcher = EngineLauncher.of({
      launch: () =>
        Effect.succeed({
          write: () => Effect.void,
          track: Effect.void,
          output: Stream.make(Buffer.from(JSON.stringify(listed))),
          exited: Effect.succeed({ code: 0, signal: null }),
        }),
    });
    const { items } = yield* pluginsOf({
      binary: "/agy",
      folder: base,
      env: {},
    }).pipe(Effect.provideService(EngineLauncher, launcher));
    const icons = new Map([
      ["svg", address("image/svg+xml", svg)],
      ["png", address("image/png", png)],
      ["both", address("image/png", png)],
      ["gdocs", google],
    ]);
    expect(items).toEqual(
      listed.map(({ name, enabled }) => ({
        id: name,
        name,
        state: enabled ? "enabled" : "disabled",
        ...(name === "gdocs" ? { name: "Google Docs", description: "Edit documents." } : {}),
        ...(name === "other" ? { name: "Other app", description: "Take notes." } : {}),
        ...(icons.has(name) ? { icon: icons.get(name) } : {}),
      })),
    );
  }).pipe(Effect.scoped),
);

/** An `agy` whose list is `listed` and whose other commands end with `code`. */
function listingAgy(listed: readonly object[], code = 0) {
  const calls: (readonly string[])[] = [];
  const service = EngineLauncher.of({
    launch: ({ args }) => {
      calls.push(args);
      const list = args[1] === "list";
      return Effect.succeed({
        write: () => Effect.void,
        track: Effect.void,
        output: Stream.make(Buffer.from(list ? JSON.stringify(listed) : "TOKEN=private")),
        exited: Effect.succeed({ code: list ? 0 : code, signal: null }),
      });
    },
  });
  return { calls, service };
}
const AGY = { binary: "/agy", folder: "/catalogue", env: {} };
const LIST = ["plugin", "list", "--json"];
const firebase = { name: "firebase", enabled: true, source: "antigravity-plugins-official" };

it.effect("Antigravity uninstalls only a marketplace plugin whose name is one plugin's", () =>
  Effect.gen(function* () {
    const twice = { ...firebase, name: "twice" };
    const agy = listingAgy([firebase, { name: "local", enabled: true }, twice, twice]);
    const { items } = yield* pluginsOf(AGY).pipe(
      Effect.provideService(EngineLauncher, agy.service),
    );
    expect(items.filter((item) => item.removable).map((item) => item.id)).toEqual(["firebase"]);

    agy.calls.length = 0;
    const uninstall = (name: string) =>
      setPlugin(AGY, "uninstall", name).pipe(Effect.provideService(EngineLauncher, agy.service));
    for (const name of ["local", "twice", "gone"])
      expect((yield* Effect.flip(uninstall(name)))._tag).toBe("ENGINE_REFUSED");
    expect(agy.calls).toEqual([LIST, LIST, LIST]);
    yield* uninstall("firebase");
    expect(agy.calls.slice(3)).toEqual([LIST, ["plugin", "uninstall", "firebase"]]);

    const failing = listingAgy([firebase], 1);
    const failed = yield* Effect.flip(
      setPlugin(AGY, "uninstall", "firebase").pipe(
        Effect.provideService(EngineLauncher, failing.service),
      ),
    );
    expect(failed.message).not.toContain("private");
  }).pipe(Effect.scoped),
);

it.effect("installed plugins are listed when the public directory doesn't answer in time", () =>
  Effect.gen(function* () {
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllGlobals()));
    const reading = yield* Effect.forkScoped(
      pluginsOf(AGY, true).pipe(
        Effect.provideService(EngineLauncher, listingAgy([firebase]).service),
      ),
    );
    yield* TestClock.adjust("3 seconds");
    const list = yield* Fiber.join(reading);
    expect(list.items.map((item) => item.id)).toEqual(["firebase"]);
    expect(list.directoryUnavailable).toBe(true);
  }).pipe(Effect.scoped),
);

describe("Antigravity edit diffs, question ordering, toolSummary stripping, and outliving work", () => {
  test("formOf restores numeric order for q1..q10 keys sent lexically", () => {
    const form = formOf("req-1", "t1/call-1", {
      mode: "form",
      toolCallId: "call-1",
      requestedSchema: {
        properties: {
          q1: { type: "string", title: "First" },
          q10: { type: "string", title: "Tenth" },
          q2: { type: "string", title: "Second" },
        },
      },
    });
    expect(form?.request.fields.map((field) => field.key)).toEqual(["q1", "q2", "q10"]);
  });

  test("presented synthesizes edit/write diffs from rawInput when ACP sends none and strips toolSummary", () => {
    const edited = presented(
      {
        name: "multi_replace_file_content",
        kind: "edit",
        locations: [{ path: join(FOLDER, "app.ts") }],
        rawInput: {
          TargetFile: join(FOLDER, "app.ts"),
          ReplacementChunks: [
            { TargetContent: "oldA", ReplacementContent: "newA" },
            { TargetContent: "oldB", ReplacementContent: "newB" },
          ],
          toolSummary: "Edit app.ts",
        },
      },
      FOLDER,
    );
    expect(edited.diffs).toEqual([
      { path: join(FOLDER, "app.ts"), before: "oldA", after: "newA" },
      { path: join(FOLDER, "app.ts"), before: "oldB", after: "newB" },
    ]);
    expect(edited.input).not.toContain("toolSummary");

    // Non-edit tools with a content field never synthesize fake file diffs.
    const nonEdit = presented(
      {
        name: "mcp_matter_send",
        kind: "other",
        rawInput: { path: "note.md", content: "hello", toolSummary: "Send note" },
      },
      FOLDER,
    );
    expect(nonEdit.diffs).toBeUndefined();
    expect(nonEdit.input).toBe(JSON.stringify({ path: "note.md", content: "hello" }));

    // An overwrite without ACP's diff keeps rawInput visible instead of disguising it as a new file.
    const overwrite = presented(
      {
        name: "write_to_file",
        kind: "edit",
        rawInput: {
          TargetFile: join(FOLDER, "app.ts"),
          CodeContent: "replacement",
          Overwrite: true,
        },
      },
      FOLDER,
    );
    expect(overwrite.diffs).toBeUndefined();
    expect(overwrite.input).toContain('"Overwrite":true');
  });

  test("non-daemon background commands and schedules outlive a completed prompt without opening or stalling turns", () => {
    let cur = begin(NO_TURN, "t1");
    // A daemon command does not keep background running after the prompt settles.
    cur = step(
      cur.turns,
      {
        sessionUpdate: "tool_call",
        toolCallId: "daemon-1",
        kind: "execute",
        status: "in_progress",
        rawInput: { CommandLine: "npm run dev", IsDaemon: true },
      },
      FOLDER,
    );
    // A non-daemon command and a schedule outlive the prompt.
    cur = step(
      cur.turns,
      {
        sessionUpdate: "tool_call",
        toolCallId: "cmd-1",
        kind: "execute",
        status: "in_progress",
        rawInput: { CommandLine: "pnpm test" },
      },
      FOLDER,
    );
    cur = step(
      cur.turns,
      {
        sessionUpdate: "tool_call",
        toolCallId: "sched-1",
        name: "schedule",
        title: "Run schedule",
        kind: "other",
        status: "in_progress",
      },
      FOLDER,
    );
    const settled = ended(cur.turns, { outcome: "completed" });
    expect(settled.events).toContainEqual({ kind: "background", running: true });

    // A later transient failure on turn 2 preserves turn 1's outliving work.
    const t2Failed = ended(begin(settled.turns, "t2").turns, {
      outcome: "failed",
      cause: "overloaded",
    });
    expect(t2Failed.turns.outliving.has("cmd-1")).toBe(true);
    expect(t2Failed.turns.outliving.has("sched-1")).toBe(true);
    expect(t2Failed.turns.background).toBe(true);

    // An old progress update during a newer agy-owned wake never reopens the row or blocks usage_update.
    let wake = step(
      t2Failed.turns,
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "wake" },
      },
      FOLDER,
    );
    wake = step(
      wake.turns,
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "cmd-1",
        status: "in_progress",
        rawOutput: { output: "still running" },
      },
      FOLDER,
    );
    expect(wake.events).toEqual([]);
    expect(wake.turns.open.size).toBe(0);
    const wakeDone = step(
      wake.turns,
      { sessionUpdate: "usage_update", used: 10, size: 1000 },
      FOLDER,
    );
    expect(wakeDone.turns.turn).toBeNull();

    // Completing the background command between turns updates its original call with turn: null.
    const cmdDone = step(
      wakeDone.turns,
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "cmd-1",
        status: "completed",
        rawOutput: { output: "ok" },
      },
      FOLDER,
    );
    expect(cmdDone.turns.turn).toBeNull();
    expect(cmdDone.events).toEqual([
      { kind: "tool", turn: null, call: "t1/cmd-1", report: { status: "completed", output: "ok" } },
    ]);
    // Schedule is still open, keeping background true so Matter doesn't rest the connection.
    expect(cmdDone.turns.outliving.has("sched-1")).toBe(true);
    expect(cmdDone.turns.background).toBe(true);
    const schedDone = step(
      cmdDone.turns,
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "sched-1",
        status: "completed",
      },
      FOLDER,
    );
    expect(schedDone.turns.outliving.size).toBe(0);
    expect(schedDone.turns.background).toBe(false);
    expect(schedDone.events).toEqual([
      { kind: "tool", turn: null, call: "t1/sched-1", report: { status: "completed" } },
      { kind: "background", running: false },
    ]);

    // Hold expiry drops held commands while keeping schedules (and their background keepalive).
    const expired = clearOutliving(t2Failed.turns, "commands");
    expect(expired.turns.outliving.has("cmd-1")).toBe(false);
    expect(expired.turns.outliving.has("sched-1")).toBe(true);
    expect(expired.turns.background).toBe(true);
    expect(expired.events).toEqual([]);
    // Clearing all outliving work turns background off.
    const allCleared = clearOutliving(expired.turns, "all");
    expect(allCleared.turns.background).toBe(false);
    expect(allCleared.events).toEqual([{ kind: "background", running: false }]);
  });
});
