import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import * as Stream from "effect/Stream";
import { afterAll, expect } from "vitest";
import { antigravityDriver } from "../src/agent/drivers/antigravity.ts";
import { copySkills } from "../src/agent/drivers/antigravity-skills.ts";
import { EngineLauncher, type Launch, type SessionStart } from "../src/agent/drivers/engine.ts";
import { fakeHost } from "./fake-engine.ts";
import { type Item, recordedAgy, recording, sends, tempOf, through } from "./recorded-agy.ts";

// The real `agy` finding, reading and writing a quark's skill, replayed
// (`tests/fixtures/antigravity/README.md`).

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
/** The skills folder of the session's own `agy`. */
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
        const session = yield* driverOn(agy).open(startIn(root, { skills: [skills] }), fakeHost());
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

it.effect("a conversation taken up again is given the skills again", () =>
  Effect.gen(function* () {
    const { root, skills } = yield* garden;
    const scene = through(recording("skills-resume"), sends("session/prompt")).slice(0, -1);
    const resumed = scene.find(sends("session/resume")) as {
      in: { params: { sessionId: string } };
    };
    const agy = recordedAgy([scene], { root });
    const session = yield* driverOn(agy).open(
      startIn(root, { mode: "decides", resume: resumed.in.params.sessionId, skills: [skills] }),
      fakeHost(),
    );
    expect(session.fresh).toBe(false);
    expect(yield* agy.unmade).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("an agy that takes no more folders is given none (scene)", () =>
  Effect.gen(function* () {
    const { root, skills } = yield* garden;
    const scene = through(recording("turn"), sends("session/prompt"))
      .slice(0, -1)
      .map(
        (item) =>
          JSON.parse(JSON.stringify(item).replace(/,"additionalDirectories":\{\}/g, "")) as Item,
      );
    const agy = recordedAgy([scene], { root });
    yield* driverOn(agy).open(startIn(root, { skills: [skills] }), fakeHost());
    expect(yield* agy.unmade).toEqual([]);
    expect(existsSync(given(agy.launched))).toBe(false);
  }).pipe(Effect.scoped),
);

it.effect("skills that can't be read fail the start", () =>
  Effect.gen(function* () {
    const { base, root, skills } = yield* garden;
    yield* Effect.promise(() => rm(join(base, "package", ".claude-plugin"), { recursive: true }));
    const scene = through(recording("skills"), sends("session/new")).slice(0, -1);
    const failure = yield* driverOn(recordedAgy([scene], { root }))
      .open(startIn(root, { skills: [skills] }), fakeHost())
      .pipe(Effect.flip);
    expect(failure._tag).toBe("ENGINE_START_FAILED");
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
    symlinkSync(join(base, "secret.md"), join(skills, "shed", "references", "outside.md"), "file");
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
