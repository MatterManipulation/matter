import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { afterEach, expect, test } from "vitest";
import { Schedules } from "../src/home/schedules.ts";
import { Transcript, transcriptFile } from "../src/home/transcript.ts";
import { onHome } from "./home.ts";

// Format-7 schedules and turn records written by hand in their current shape
// and read back through Matter's own strict readers from disk.

let home: string | undefined;
afterEach(async () => {
  if (home) await rm(home, { recursive: true, force: true });
  home = undefined;
});

it.effect("main's schedules file, with plain repeats, reads as it was written", () =>
  Effect.gen(function* () {
    const path = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "matter-main-format-")));
    home = path;
    const written = [
      {
        id: "6c2b3f0e-8d5a-4c41-9b0e-1f7a2d3c4b5a",
        conversation: { kind: "matter" },
        text: "Summarise my inbox",
        repeat: { kind: "days", days: ["mon", "wed", "fri"], hour: 9, minute: 30 },
        on: true,
        after: 1_762_100_000_000,
        last: { outcome: "sent", at: 1_762_150_000_000 },
      },
      {
        id: "0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f",
        conversation: {
          kind: "quark",
          installation: "a1b2c3d4e5f6a7b8",
          key: "helper",
          record: "0123456789abcdef0123456789abcdef",
        },
        text: "Check the build",
        repeat: { kind: "once", at: "2026-11-04T08:00" },
        on: false,
        after: 1_762_100_000_000,
        last: { outcome: "skipped", at: 1_762_160_000_000, reason: "its agent was gone" },
      },
      {
        id: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
        conversation: { kind: "matter" },
        text: "Anything new?",
        repeat: { kind: "hours", every: 3 },
        on: true,
        after: 1_762_100_000_000,
      },
    ];
    yield* Effect.promise(() => writeFile(join(path, "schedules.json"), JSON.stringify(written)));
    const current = yield* Schedules.use((s) => s.current).pipe(
      Effect.provide(onHome(path, Schedules.layer)),
    );
    expect(current).toEqual(written);
  }),
);

test("turn records, their outcomes, reasons, usage and Fast mode, and a failure that names no cause, read as written", async () => {
  home = await mkdtemp(join(tmpdir(), "matter-main-format-"));
  const usage = { totalTokens: 1200, inputTokens: 1000, outputTokens: 200, cachedReadTokens: 900 };
  const records = [
    { kind: "start", id: "s1", at: 1, turn: "t1", engine: "claude" },
    { kind: "turn", id: "t1", at: 2, engine: "claude", outcome: "completed", usage, fast: true },
    { kind: "start", id: "s2", at: 3, turn: "t2", engine: "claude" },
    {
      kind: "turn",
      id: "t2",
      at: 4,
      engine: "claude",
      outcome: "failed",
      reason: "the plan's usage limit was reached",
    },
    { kind: "start", id: "s3", at: 5, turn: "t3", engine: "claude" },
    { kind: "turn", id: "t3", at: 6, engine: "claude", outcome: "cancelled" },
    { kind: "start", id: "s4", at: 7, turn: "t4", engine: "claude" },
    {
      kind: "turn",
      id: "t4",
      at: 8,
      engine: "claude",
      outcome: "interrupted",
      reason: "Matter quit",
    },
  ];
  const path = join(home, "transcript.jsonl");
  await writeFile(path, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`);
  const transcript = await Effect.runPromise(Transcript.open(transcriptFile(path)));
  const turns = transcript.list().filter((entry) => entry.kind === "turn");
  expect(turns).toEqual(records.filter((record) => record.kind === "turn"));
  // Nothing read as damaged.
  expect(transcript.list().filter((entry) => entry.kind === "note")).toEqual([]);
});
