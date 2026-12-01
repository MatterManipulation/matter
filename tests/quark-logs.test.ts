import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, expect, onTestFinished, test } from "vitest";
import { Home } from "../src/home/home.ts";
import { matterLogFile } from "../src/home/matter-log-line.ts";
import {
  logWriter,
  MATTER_LOG_SHOWN,
  matterLog,
  QuarkLogs,
  quarkOwnLog,
} from "../src/quark-host/quark-log.ts";
import type { JsonValue } from "../src/sdk/json.ts";
import { testTools } from "./endpoint-on.ts";
import { fixture } from "./fixture.ts";
import type { QuarkHost } from "./host-fixture.ts";
import { testHost } from "./host-fixture.ts";
import { callNow } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function running() {
  const root = await tempFolder("quark-logs");
  const installed = await fixture(root);
  const host: QuarkHost = testHost(installed.installed, installed.home);
  cleanups.push(() => host.dispose());
  await host.start();
  const call = (member: string, input: JsonValue) =>
    callNow(host, "fixture", { service: "fixture.workspace", member, input });
  const lines = async () =>
    (await readFile(quarkOwnLog(installed.home, "fixture"), "utf8")).split("\n").filter(Boolean);
  return { home: installed.home, host, call, lines };
}

test("a quark's entries reach its own log, one line each, in one format", async () => {
  const { call, lines, host } = await running();
  const heard: string[] = [];
  host.subscribeLogs((quarkId, line) => heard.push(`${quarkId}: ${line}`));
  await call("log", { level: "info", message: "deployed", fields: { app: "x" } });
  await call("log", { level: "warn", message: "two\nlines" });
  await call("log", { level: "error", message: "y".repeat(3_000), big: true, fields: { at: 1 } });
  await expect.poll(async () => (await lines().catch(() => [])).length).toBe(3);
  const [deployed, broken, long] = await lines();
  expect(deployed).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z info deployed \{"app":"x"\}$/);
  expect(broken).toMatch(/ warn two\\nlines$/);
  // A message is cut at 2 KB; a value JSON can't say is written as its digits.
  expect(long).toMatch(/ error y{2047}… \{"at":1,"big":"12345678901234567890"\}$/);
  expect(heard).toHaveLength(3);
  expect(heard[0]).toMatch(/^fixture: .* info deployed/);
});

/** A home's quark logs as main keeps them, on the test's clock. */
const ownLogs = (home: string) =>
  Effect.map(Layer.build(QuarkLogs.layer), (built) => Context.get(built, QuarkLogs)).pipe(
    Effect.provideService(Home, { path: home }),
  );

it.effect("past 100 entries a second, entries are dropped and one line says how many", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("log-rate"));
    const logs = yield* ownLogs(home);
    for (let n = 0; n < 150; n++) yield* logs.write("fixture", "info", `entry ${n}`, undefined);
    yield* TestClock.adjust("1 second");
    const written = yield* logs.read("fixture", 200);
    expect(written).toHaveLength(101);
    expect(written.at(-1)).toMatch(/warn Matter dropped 50 entries/);
  }).pipe(Effect.scoped),
);

it.effect(
  "a host's command failure reaches disk and the Log tab even when the quark floods its log",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("command-failure-log"));
      const logs = yield* ownLogs(home);
      const heard: string[] = [];
      yield* logs.lines(({ line }) => heard.push(line));
      for (let at = 0; at < 150; at++) yield* logs.write("fixture", "info", String(at), undefined);
      yield* logs.failure("fixture", {
        message: "failed",
        code: "COMMAND_DIED",
        guidance: "check",
      });
      const coded = (line: string) => line.includes('"code":"COMMAND_DIED"');
      expect((yield* logs.read("fixture", 200)).some(coded)).toBe(true);
      expect(heard.some(coded)).toBe(true);
    }).pipe(Effect.scoped),
);

test("a log past 1 MB moves aside, and five are kept", async () => {
  const root = await tempFolder("rotation");
  const path = join(root, "logs", "x.log");
  await mkdir(join(root, "logs"));
  await writeFile(path, "current\n".padStart(1_048_576 + 8, "."));
  for (let kept = 1; kept <= 5; kept += 1) await writeFile(`${path}.${kept}`, `old ${kept}\n`);
  const writer = logWriter();
  await Effect.runPromise(writer.append(path, "new\n"));
  expect(await readFile(path, "utf8")).toBe("new\n");
  expect((await readFile(`${path}.1`, "utf8")).endsWith("current\n")).toBe(true);
  for (let kept = 2; kept <= 5; kept += 1)
    expect(await readFile(`${path}.${kept}`, "utf8")).toBe(`old ${kept - 1}\n`);
  await expect(readFile(`${path}.6`, "utf8")).rejects.toThrow();
});

it.effect(
  "Matter's own log reads back its newest lines, from its moved-aside file too, within its bound",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("matter-log-tail"));
      const path = matterLogFile(home);
      yield* Effect.promise(async () => {
        await mkdir(join(home, "logs"));
        await writeFile(`${path}.1`, "older\n");
        await writeFile(
          path,
          "2026-11-23T10:00:00.000Z Unhandled rejection: lost\n  Error: lost\n",
        );
      });
      const logs = yield* ownLogs(home);
      const first = yield* logs.matterTail;
      expect(first).toEqual([
        "older",
        "2026-11-23T10:00:00.000Z Unhandled rejection: lost",
        "  Error: lost",
      ]);
      // Past its bound, only the newest lines come, and a line too long is cut.
      yield* Effect.promise(() =>
        writeFile(
          path,
          `${Array.from({ length: 2_000 }, (_, at) => `line ${at}`).join("\n")}\n${"x".repeat(5_000)}\n`,
        ),
      );
      const tail = yield* logs.matterTail;
      expect(tail.length).toBeLessThanOrEqual(MATTER_LOG_SHOWN.lines);
      expect(tail.at(-2)).toBe("line 1999");
      expect(tail.at(-1)).toMatch(/^x{2048}… \(cut: this line is 5000 bytes\)$/);
      expect(tail.reduce((bytes, line) => bytes + line.length + 1, 0)).toBeLessThanOrEqual(
        MATTER_LOG_SHOWN.bytes,
      );
    }).pipe(Effect.scoped),
);

test("Matter's own log keeps a failure's stack under its line, and moves aside past 1 MB too", async () => {
  const home = await tempFolder("matter-log");
  const path = matterLogFile(home);
  await mkdir(join(home, "logs"));
  await writeFile(path, "current\n".padStart(1_048_576 + 8, "."));
  const error = new Error("lost");
  await Effect.runPromise(matterLog(home).write("Unhandled rejection: lost", error.stack));
  const [line, stack] = (await readFile(path, "utf8")).split("\n");
  expect(line).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z Unhandled rejection: lost$/);
  expect(stack).toBe("  Error: lost");
  expect((await readFile(`${path}.1`, "utf8")).endsWith("current\n")).toBe(true);
});

test("an agent reads both of a quark's logs: Matter's lines about it, and its own", async () => {
  const { home, host, call } = await running();
  await call("log", { level: "warn", message: "token expires soon" });
  const tools = testTools(home, { host });
  onTestFinished(() => tools.dispose());
  const answer = async () =>
    JSON.parse(
      (
        (await tools.call("matter_log", { quark: "fixture" })).content[0] as {
          text: string;
        }
      ).text,
    );
  await expect.poll(async () => (await answer()).quark.text).toMatch(/warn token expires soon$/);
  const { matter, quark } = await answer();
  expect(matter.log).toBe(join(home, "logs", "fixture.log"));
  expect(matter.text).toContain("1.0.0");
  expect(quark.log).toBe(join(home, "logs", "fixture.quark.log"));
});

test("what the Log tab reads and the lines told after it never share or lose a line", async () => {
  const { call, host } = await running();
  const told: string[] = [];
  let read: string[] | undefined;
  let reading: Promise<unknown> | undefined;
  // As the tab does, a line told before the read answers is in the answer.
  // The read starts as the first line is told, while the rest still come.
  host.subscribeLogs((_quarkId, line) => {
    if (read) told.push(line);
    else
      reading ??= host.readLog("fixture", 1_000).then((lines) => {
        read = lines;
      });
  });
  await call("flood", { count: 100 });
  const entries = () => [...(read ?? []), ...told].filter((line) => / info entry \d+$/.test(line));
  await expect.poll(() => entries().length).toBe(100);
  expect(new Set(entries()).size).toBe(100);
  await reading;
});
