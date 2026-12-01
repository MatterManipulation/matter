// What a follow can name: 256 helpers on one computer (`FOLLOWED_MAX`).
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { expect } from "vitest";
import { ConversationClosed } from "../src/agent/conversation-failures.ts";
import { makeHelpersElsewhere } from "../src/agent/helpers-elsewhere.ts";
import { FOLLOWED_MAX } from "../src/contract/computer-agents.ts";
import { type FollowedRecord, followedSchema } from "../src/home/helpers-elsewhere.ts";

const MAC = "0d9c3a4e-8f5b-4c1d-9a2e-6b7f8c9d0e1f";
const id = (n: number) => n.toString(16).padStart(32, "0");
const record = (n: number): FollowedRecord => ({
  helper: id(n),
  computer: MAC,
  name: "Mac",
  device: "7c1f2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b",
  starter: { kind: "matter" },
  call: `call-${n}`,
});

/** The index holding `kept`, and what it is saved as. */
const withIndex = (kept: readonly FollowedRecord[]) =>
  Effect.gen(function* () {
    const saved = { current: kept };
    const core = yield* makeHelpersElsewhere({
      // Nothing answers: these tests are of the index alone.
      ask: () => Effect.never,
      load: Effect.succeed(kept),
      save: (records) =>
        Effect.sync(() => {
          saved.current = records;
        }),
      // A row read fails, which lets nothing go as Matter starts.
      // A conversation that can't be held now, which is no sign it is gone.
      reach: () => Effect.fail(new ConversationClosed({ engine: "claude" })),
      bound: () => Effect.succeed("read"),
      handOff: () => Effect.succeed(false),
      noneLeft: Effect.void,
      open: () => {},
      log: () => {},
    });
    yield* core.begin();
    return { core, saved };
  });

it.effect(
  "a start past the 256 a follow names is refused: every one the index names is followed",
  () =>
    Effect.gen(function* () {
      const full = Array.from({ length: FOLLOWED_MAX }, (_, n) => record(n));
      const { core, saved } = yield* withIndex(full);
      const refused = yield* Effect.result(core.admit(record(FOLLOWED_MAX)));
      expect(Result.isFailure(refused) && (refused.failure as { code?: string }).code).toBe(
        "SUBAGENTS_ELSEWHERE_FULL",
      );
      expect(saved.current).toHaveLength(FOLLOWED_MAX);
    }),
);

it.effect(
  "the index holds only starters rooted here: one in another computer's tree isn't read",
  () =>
    Effect.gen(function* () {
      const decoded = (starter: unknown) =>
        Result.isSuccess(
          Schema.decodeUnknownResult(followedSchema)(
            { ...record(1), starter },
            {
              onExcessProperty: "error",
            },
          ),
        );
      expect(decoded({ kind: "matter" })).toBe(true);
      expect(decoded({ kind: "helper", parent: { kind: "matter" }, helper: id(2) })).toBe(true);
      expect(
        decoded({
          kind: "helper",
          parent: { kind: "computer", device: "7c1f2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b", tree: id(3) },
          helper: id(3),
        }),
      ).toBe(false);
    }),
);

it("the index keeps that a start isn't answered, never the start: an entry holding one isn't read", () => {
  const read = Schema.decodeUnknownResult(followedSchema);
  const reads = (unanswered: unknown) =>
    Result.isSuccess(read({ ...record(1), unanswered }, { onExcessProperty: "error" }));
  expect(reads(true)).toBe(true);
  expect(
    reads({ input: { engine: "codex", description: "Build", prompt: "Fix the build." } }),
  ).toBe(false);
});
