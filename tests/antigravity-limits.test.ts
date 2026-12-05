import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect, test } from "vitest";
import { agyQuota, makeAgyLimits, NO_LIMITS } from "../src/agent/drivers/antigravity-limits.ts";
import { ledgerOf } from "../src/owned-process.ts";

// `agy usage --json` as `agy` 1.5.24 printed it, every number and time made
// up (`fixtures/antigravity/README.md`), read at 13:00Z on 2026-12-04.
const FIXTURE = new URL("./fixtures/antigravity/usage.json", import.meta.url);
const usage = readFileSync(FIXTURE, "utf8");
const READ_AT = Date.parse("2026-12-04T13:00:00Z");
const posix = process.platform !== "win32";

describe("agy usage's answer", () => {
  test("each group's 5-hour and 7-day windows, used as said, and an untouched one's epoch reset dropped", () => {
    expect(agyQuota(usage, READ_AT)).toEqual({
      state: "ok",
      extraUsage: false,
      windows: [
        {
          id: "gemini-weekly",
          label: "Gemini 7-day",
          short: "Gemini 7d",
          scope: "other",
          usedPercent: 25,
          resetsAt: Date.parse("2026-12-08T15:00:00Z"),
        },
        {
          id: "gemini-5h",
          label: "Gemini 5-hour",
          short: "Gemini 5h",
          scope: "other",
          usedPercent: 60,
          resetsAt: Date.parse("2026-12-04T15:00:00Z"),
        },
        {
          id: "3p-weekly",
          label: "Claude & GPT 7-day",
          short: "Claude & GPT 7d",
          scope: "other",
          usedPercent: 0,
        },
        {
          id: "3p-5h",
          label: "Claude & GPT 5-hour",
          short: "Claude & GPT 5h",
          scope: "other",
          usedPercent: 0,
        },
      ],
    });
  });

  test("output that doesn't fit is no limits", () => {
    const answer = JSON.parse(usage);
    const bucket = answer.command.data.groups[0].buckets[0];
    for (const changed of [
      "",
      "Gemini Models\tWeekly Limit Remaining\t75%",
      "{",
      JSON.stringify({ ...answer, status: "ERROR" }),
      JSON.stringify({ ...answer, command: { ...answer.command, name: "model" } }),
      JSON.stringify({ ...answer, command: { name: "usage", data: { groups: "Gemini" } } }),
      JSON.stringify({
        ...answer,
        command: {
          name: "usage",
          data: { groups: [{ buckets: [{ ...bucket, remaining_fraction: "0.75" }] }] },
        },
      }),
    ])
      expect(agyQuota(changed, READ_AT)).toEqual(NO_LIMITS);
  });
});

/** An `agy` whose `agy usage --json` runs `body`, counting its runs; any
 * other arguments end it with 9. */
const scripted = Effect.fn("LimitsTest.scripted")(function* (body: string, version = "1.5.24") {
  const folder = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "agy-limits-"))),
    (made) => Effect.promise(() => rm(made, { recursive: true, force: true })),
  );
  const binary = join(folder, "agy");
  yield* Effect.promise(async () => {
    await writeFile(
      binary,
      `#!/bin/sh\necho run >> "$0.runs"\n[ "$1 $2" = "usage --json" ] || exit 9\n${body}\n`,
    );
    await chmod(binary, 0o755);
  });
  const logs: string[] = [];
  const limits = yield* makeAgyLimits({
    env: { PATH: process.env.PATH ?? "" },
    temps: join(folder, "temps"),
    ledger: ledgerOf(() => () => {}),
    log: (text) => void logs.push(text),
  });
  const runs = () =>
    existsSync(`${binary}.runs`)
      ? readFileSync(`${binary}.runs`, "utf8").split("\n").length - 1
      : 0;
  return {
    read: (when: "turn" | "open") => limits(when, { binary, version }),
    binary,
    runs,
    logs,
  };
});
const answers = `cat '${FIXTURE.pathname}'`;

it.effect.runIf(posix)("a turn's end runs agy usage --json and reads its windows", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(READ_AT);
    const agy = yield* scripted(answers);
    const reading = yield* agy.read("turn");
    expect(reading).toEqual(agyQuota(usage, READ_AT));
    expect(reading?.windows).toHaveLength(4);
    expect(agy.runs()).toBe(1);
    expect(agy.logs).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect.runIf(posix)(
  "an agy older than 1.5.22 has no agy usage: it isn't run, and Usage says to update it",
  () =>
    Effect.gen(function* () {
      const agy = yield* scripted(answers, "1.5.21");
      const update = {
        ...NO_LIMITS,
        note: "Update Antigravity to 1.5.22 or newer to see limits.",
      };
      expect(yield* agy.read("turn")).toEqual(update);
      expect(yield* agy.read("open")).toEqual(update);
      expect(agy.runs()).toBe(0);
      expect(agy.logs).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect.runIf(posix)(
  "a session with no account quota (exit 2) shows no limits and logs nothing; a conversation opening doesn't run it again, a turn's end does",
  () =>
    Effect.gen(function* () {
      // The words are made up: only the exit is read.
      const agy = yield* scripted("echo 'A Gemini API key has no account quota.' >&2\nexit 2");
      expect(yield* agy.read("turn")).toEqual(NO_LIMITS);
      expect(yield* agy.read("open")).toBeUndefined();
      expect(agy.runs()).toBe(1);
      expect(yield* agy.read("turn")).toEqual(NO_LIMITS);
      expect(agy.runs()).toBe(2);
      expect(agy.logs).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect.runIf(posix)(
  "garbage, a failure, a flood or a missing agy shows no limits and logs one line, never what it printed",
  () =>
    Effect.gen(function* () {
      for (const [body, said] of [
        ["echo 'made-up-account@example.com quota'", "held no limit"],
        ["echo 'made-up-account@example.com' >&2\nexit 1", "ended with code 1"],
        ["exec yes made-up-account", "printed too much"],
      ] as const) {
        const agy = yield* scripted(body);
        expect(yield* agy.read("turn")).toEqual(NO_LIMITS);
        expect(yield* agy.read("turn")).toEqual(NO_LIMITS);
        expect(agy.runs()).toBe(2);
        expect(agy.logs).toHaveLength(1);
        expect(agy.logs[0]).toContain(said);
        expect(agy.logs.join("\n")).not.toContain("made-up");
      }
      const missing = yield* scripted(answers);
      yield* Effect.promise(() => rm(missing.binary));
      expect(yield* missing.read("turn")).toEqual(NO_LIMITS);
      expect(missing.logs).toEqual(["Antigravity's limits aren't shown: agy didn't start"]);
    }).pipe(Effect.scoped),
);

it.effect.runIf(posix)("two reads at once run agy usage once, and both get its reading", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(READ_AT);
    const agy = yield* scripted(`while [ ! -f "$0.go" ]; do sleep 0.02; done\n${answers}`);
    const first = yield* Effect.forkScoped(agy.read("turn"));
    yield* Effect.yieldNow;
    const second = yield* Effect.forkScoped(agy.read("open"));
    yield* Effect.yieldNow;
    yield* Effect.promise(() => writeFile(`${agy.binary}.go`, ""));
    const [one, two] = [yield* Fiber.join(first), yield* Fiber.join(second)];
    expect(agy.runs()).toBe(1);
    expect(two).toEqual(one);
    expect(one?.windows).toHaveLength(4);
  }).pipe(Effect.scoped),
);
