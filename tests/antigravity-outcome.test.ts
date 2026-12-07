import { mkdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe, expect, test } from "vitest";
import {
  classifyQuotaOutcome,
  parseResetAt,
  proseResetDelayHeuristic,
  watchPromptOutcome,
} from "../src/agent/drivers/antigravity-outcome.ts";
import { turnFailure } from "../src/agent/engine-failures.ts";

// Fixtures adapted from T3 Code (MIT, © T3 Tools Inc.):
// apps/server/src/provider/acp/AntigravityTurnOutcome.test.ts

const USER_INPUT = 14;
const PLANNER_RESPONSE = 15;
const TOOL = 8;
const ERROR_MESSAGE = 17;

const errorPayload = (error: string) =>
  Buffer.concat([
    Buffer.from([0x0a, 0x24]),
    Buffer.from(
      `Agent execution terminated due to error.\u0012agent executor error: ${error}: ${error}\n(1) attached stack trace\n  -- stack trace:`,
    ),
  ]);

// Structured quotaResetDelay takes precedence over RetryInfo.retryDelay and an unparsable timestamp.
const QUOTA_ERROR = errorPayload(
  "Error 429, Message: Quota exhausted for test model., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.RetryInfo retryDelay:42s] map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:googleapis.com metadata:map[quotaResetDelay:3600s quotaResetTimeStamp:soon] reason:QUOTA_EXHAUSTED]]",
);
const RATE_LIMIT_ERROR = errorPayload(
  "Error 429, Message: Resource has been exhausted (e.g. check quota)., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:cloudcode-pa.googleapis.com reason:RATE_LIMIT_EXCEEDED] map[@type:type.googleapis.com/google.rpc.RetryInfo retryDelay:42s]]",
);
const ABSOLUTE_QUOTA_ERROR = errorPayload(
  "Error 429, Message: Quota exhausted for test model., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:googleapis.com metadata:map[quotaResetDelay:3600s quotaResetTimeStamp:2026-11-09T01:05:00Z] reason:QUOTA_EXHAUSTED]]",
);
// Antigravity 1.5 states the quota reset only as a Go duration in its message prose.
const STATUS_QUOTA_ERROR = Buffer.concat([
  Buffer.from([0x12, 0x6e]),
  Buffer.from(
    "RESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 4m42s.",
  ),
]);
const INVALID_ARGUMENT_ERROR = errorPayload(
  "Error 400, Message: Request contains an invalid argument., Status: INVALID_ARGUMENT, Details: []",
);
// A model reply quoting a quota notice is a PLANNER_RESPONSE, never an error step.
const QUOTED_NOTICE = Buffer.from(
  "Usage Limit Reached\n\nYou have reached your current quota for this period. Your limit will reset in 1 hour.",
);

const folder = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "agy-outcome-test-"))),
  (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
);

describe("Antigravity quota reset parsing", () => {
  test("structured timestamp and Go duration fields outrank the prose heuristic", () => {
    const now = 1_700_000_000_000;
    expect(parseResetAt(new TextDecoder().decode(ABSOLUTE_QUOTA_ERROR), now)).toEqual({
      resetsAt: Date.parse("2026-11-09T01:05:00Z"),
      source: "structured",
    });
    expect(parseResetAt(new TextDecoder().decode(QUOTA_ERROR), now)).toEqual({
      resetsAt: now + 3_600_000,
      source: "structured",
    });
    expect(parseResetAt(new TextDecoder().decode(RATE_LIMIT_ERROR), now)).toEqual({
      resetsAt: now + 42_000,
      source: "structured",
    });
    expect(parseResetAt(new TextDecoder().decode(STATUS_QUOTA_ERROR), now)).toEqual({
      resetsAt: now + (4 * 60 + 42) * 1_000,
      source: "heuristic",
    });
    expect(proseResetDelayHeuristic("Resets in 1h30m.")).toBe(5_400_000);
    expect(proseResetDelayHeuristic("No reset time here.")).toBeUndefined();
  });

  test("cancelled turns stay cancelled even with an error step", () => {
    expect(
      classifyQuotaOutcome("cancelled", { type: ERROR_MESSAGE, payload: QUOTA_ERROR }, 0),
    ).toBeUndefined();
  });
});

describe("watchPromptOutcome", () => {
  it.effect(
    "classifies refusal and native quota/429 error steps behind end_turn as usageLimit",
    () =>
      Effect.gen(function* () {
        const root = yield* folder;
        const conversations = join(root, "conversations");
        mkdirSync(conversations, { recursive: true });
        const sessionId = "e6aba774-5472-4277-b6ee-27b2e05570a7";
        let nextIdx = 0;
        const appendSteps = (steps: readonly (readonly [number, Uint8Array])[]) => {
          const db = new DatabaseSync(join(conversations, `${sessionId}.db`));
          try {
            db.exec(
              "CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB)",
            );
            const insert = db.prepare("INSERT INTO steps VALUES (?, ?, ?)");
            for (const [type, payload] of steps) insert.run(nextIdx++, type, payload);
          } finally {
            db.close();
          }
        };
        const turn = (steps: readonly (readonly [number, Uint8Array])[], stopReason = "end_turn") =>
          Effect.gen(function* () {
            const check = yield* watchPromptOutcome(conversations, sessionId);
            appendSteps(steps);
            return yield* check(stopReason);
          });
        const input = Buffer.from("Run the fixture.");
        const reply = Buffer.from("FIXTURE_OK");

        // First prompt creates the database with an ordinary reply.
        expect(
          yield* turn([
            [USER_INPUT, input],
            [PLANNER_RESPONSE, reply],
          ]),
        ).toBeUndefined();

        // Structured quotaResetDelay behind end_turn (TestClock starts at 0).
        const quota = yield* turn([
          [USER_INPUT, input],
          [ERROR_MESSAGE, QUOTA_ERROR],
        ]);
        expect(quota).toMatchObject({
          outcome: "failed",
          cause: "usageLimit",
          resetsAt: 3_600_000,
        });
        expect(quota && turnFailure("antigravity", quota)).toBe(
          "Antigravity's usage limit is reached",
        );

        // Antigravity 1.5 prose heuristic ("Resets in 4m42s.") behind end_turn.
        expect(
          yield* turn([
            [USER_INPUT, input],
            [ERROR_MESSAGE, STATUS_QUOTA_ERROR],
          ]),
        ).toMatchObject({
          outcome: "failed",
          cause: "usageLimit",
          resetsAt: (4 * 60 + 42) * 1_000,
        });

        // Earlier error step is outside the next turn; quoting a notice is an ordinary reply.
        expect(
          yield* turn([
            [USER_INPUT, input],
            [PLANNER_RESPONSE, QUOTED_NOTICE],
          ]),
        ).toBeUndefined();

        // 429 / RESOURCE_EXHAUSTED with RetryInfo.retryDelay behind end_turn.
        expect(
          yield* turn([
            [USER_INPUT, input],
            [ERROR_MESSAGE, RATE_LIMIT_ERROR],
          ]),
        ).toMatchObject({
          outcome: "failed",
          cause: "usageLimit",
          resetsAt: 42_000,
        });

        // Absolute quotaResetTimeStamp behind end_turn after completed tool work.
        expect(
          yield* turn([
            [USER_INPUT, input],
            [PLANNER_RESPONSE, reply],
            [TOOL, reply],
            [ERROR_MESSAGE, ABSOLUTE_QUOTA_ERROR],
          ]),
        ).toMatchObject({
          outcome: "failed",
          cause: "usageLimit",
          resetsAt: Date.parse("2026-11-09T01:05:00Z"),
        });

        // Non-quota 400 error step fails visibly and is never misclassified as usageLimit.
        expect(
          yield* turn([
            [USER_INPUT, input],
            [ERROR_MESSAGE, INVALID_ARGUMENT_ERROR],
          ]),
        ).toEqual({
          outcome: "failed",
          report: "INVALID_ARGUMENT (400): Request contains an invalid argument.",
        });

        // Newer HTTP JSON body for quota exhaustion ("reason": "QUOTA_EXHAUSTED").
        const jsonQuota = errorPayload(
          'Error 429, Message: Quota exhausted., Status: RESOURCE_EXHAUSTED, Body: {"error":{"details":[{"reason":"QUOTA_EXHAUSTED","metadata":{"quotaResetTimeStamp":"2026-11-09T02:00:00Z"}}]}}',
        );
        expect(
          yield* turn([
            [USER_INPUT, input],
            [ERROR_MESSAGE, jsonQuota],
          ]),
        ).toMatchObject({
          outcome: "failed",
          cause: "usageLimit",
          resetsAt: Date.parse("2026-11-09T02:00:00Z"),
        });

        // Corrupted Claude thinking signature marks the session broken so Matter resets fresh.
        const badSig = errorPayload(
          "Error 400, Message: messages.4.content.0: Invalid `signature` in `thinking` block, Status: INVALID_ARGUMENT",
        );
        expect(
          yield* turn([
            [USER_INPUT, input],
            [ERROR_MESSAGE, badSig],
          ]),
        ).toMatchObject({
          outcome: "failed",
          sessionBroken: true,
        });

        // Google account VALIDATION_REQUIRED surfaces the HTTPS verification URL.
        const validation = errorPayload(
          '{"error":{"code":403,"status":"PERMISSION_DENIED","details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo","domain":"cloudcode-pa.googleapis.com","reason":"VALIDATION_REQUIRED","metadata":{"validation_url":"https://accounts.google.com/verify"}}]}}',
        );
        expect(
          yield* turn([
            [USER_INPUT, input],
            [ERROR_MESSAGE, validation],
          ]),
        ).toMatchObject({
          outcome: "failed",
          said: "Verify your Google account (https://accounts.google.com/verify), then send again",
        });

        // 503 UNAVAILABLE maps to overloaded; 404 before vs. after a model reply sets denied appropriately.
        expect(
          yield* turn([
            [USER_INPUT, input],
            [
              ERROR_MESSAGE,
              errorPayload("Error 503, Message: Service unavailable., Status: UNAVAILABLE"),
            ],
          ]),
        ).toMatchObject({ outcome: "failed", cause: "overloaded" });
        expect(
          yield* turn([
            [USER_INPUT, input],
            [
              ERROR_MESSAGE,
              errorPayload("Error 404, Message: Model not found., Status: NOT_FOUND"),
            ],
          ]),
        ).toMatchObject({ outcome: "failed", model: true, denied: true });
        expect(
          yield* turn([
            [USER_INPUT, input],
            [PLANNER_RESPONSE, reply],
            [ERROR_MESSAGE, errorPayload("Error 404, Message: Edge error., Status: NOT_FOUND")],
          ]),
        ).toEqual({
          outcome: "failed",
          model: true,
          report: "NOT_FOUND (404): Edge error.",
        });

        // Typed stopReason: "refusal" fails as usageLimit even with no new DB step.
        const refused = yield* turn([], "refusal");
        expect(refused).toMatchObject({ outcome: "failed", cause: "usageLimit" });
        expect(refused?.resetsAt).toBeUndefined();

        // Explicit signature or verification evidence wins even if stopReason is "refusal".
        expect(
          yield* turn(
            [
              [USER_INPUT, input],
              [ERROR_MESSAGE, badSig],
            ],
            "refusal",
          ),
        ).toMatchObject({ outcome: "failed", sessionBroken: true });
        expect(
          yield* turn(
            [
              [USER_INPUT, input],
              [ERROR_MESSAGE, validation],
            ],
            "refusal",
          ),
        ).toMatchObject({
          outcome: "failed",
          said: "Verify your Google account (https://accounts.google.com/verify), then send again",
        });

        // Body-only JSON 429 RESOURCE_EXHAUSTED and HTTP 503 Service Unavailable classify cleanly.
        expect(
          yield* turn([
            [USER_INPUT, input],
            [
              ERROR_MESSAGE,
              errorPayload(
                '{"error":{"code":429,"message":"Too many requests","status":"RESOURCE_EXHAUSTED"}}',
              ),
            ],
          ]),
        ).toMatchObject({ outcome: "failed", cause: "usageLimit" });
        expect(
          yield* turn([
            [USER_INPUT, input],
            [
              ERROR_MESSAGE,
              errorPayload(
                "Error 503, Message: The service is currently unavailable., Status: 503 Service Unavailable",
              ),
            ],
          ]),
        ).toMatchObject({ outcome: "failed", cause: "overloaded" });
        // 401 maps to signedOut; non-verification 403 maps to model denied.
        expect(
          yield* turn([
            [USER_INPUT, input],
            [
              ERROR_MESSAGE,
              errorPayload("Error 401, Message: Token expired., Status: UNAUTHENTICATED"),
            ],
          ]),
        ).toMatchObject({ outcome: "failed", cause: "signedOut" });
        expect(
          yield* turn([
            [USER_INPUT, input],
            [
              ERROR_MESSAGE,
              errorPayload("Error 403, Message: Forbidden., Status: PERMISSION_DENIED"),
            ],
          ]),
        ).toMatchObject({ outcome: "failed", model: true, denied: true });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses symlinked or corrupt databases while keeping typed refusal as usageLimit",
    () =>
      Effect.gen(function* () {
        const root = yield* folder;
        const conversations = join(root, "conversations");
        mkdirSync(conversations, { recursive: true });
        const own = "e6aba774-5472-4277-b6ee-27b2e05570a7";
        const peer = "0d9c2b4e-1111-4222-8333-944455556666";
        const append = (id: string, type: number, payload: Uint8Array) => {
          const db = new DatabaseSync(join(conversations, `${id}.db`));
          try {
            db.exec(
              "CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB)",
            );
            db.prepare("INSERT INTO steps (step_type, step_payload) VALUES (?, ?)").run(
              type,
              payload,
            );
          } finally {
            db.close();
          }
        };

        // own.db is a symlink to peer.db: peer's error step must never be read.
        append(peer, USER_INPUT, Buffer.from("peer"));
        symlinkSync(join(conversations, `${peer}.db`), join(conversations, `${own}.db`));
        const linked = yield* watchPromptOutcome(conversations, own);
        append(peer, ERROR_MESSAGE, QUOTA_ERROR);
        expect(yield* linked("end_turn")).toBeUndefined();
        const linkedRefusal = yield* linked("refusal");
        expect(linkedRefusal).toMatchObject({ outcome: "failed", cause: "usageLimit" });
        expect(linkedRefusal?.resetsAt).toBeUndefined();

        // Corrupt database file: end_turn stays unaffected, typed refusal still yields usageLimit.
        unlinkSync(join(conversations, `${own}.db`));
        writeFileSync(join(conversations, `${own}.db`), "not a database");
        const corrupt = yield* watchPromptOutcome(conversations, own);
        expect(yield* corrupt("end_turn")).toBeUndefined();
        expect(yield* corrupt("refusal")).toMatchObject({ outcome: "failed", cause: "usageLimit" });
      }).pipe(Effect.scoped),
  );
});
