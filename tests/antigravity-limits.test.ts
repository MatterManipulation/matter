import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect, test } from "vitest";
import {
  agyQuota,
  makeAgyLimits,
  NO_LIMITS,
  QUOTA_URL,
  searched,
  secretServiceSecret,
  systemKeyring,
  TOKEN_FILE,
} from "../src/agent/drivers/antigravity-limits.ts";

// Google's real answer to one `retrieveUserQuotaSummary`, asked at about
// 09:10:46Z on 2026-11-24, kept to its quota fields (`fixtures/antigravity/README.md`).
const summary: unknown = JSON.parse(
  readFileSync(new URL("./fixtures/antigravity/quota-summary.json", import.meta.url), "utf8"),
);
const ASKED = Date.parse("2026-11-24T09:10:46Z");

describe("Google's quota summary, read as T3 Code reads it", () => {
  test("each group's 5-hour and 7-day windows, and an untouched one's rolling reset dropped", () => {
    expect(agyQuota(summary, ASKED)).toEqual({
      state: "ok",
      extraUsage: false,
      windows: [
        {
          id: "gemini-weekly",
          label: "Gemini 7-day",
          short: "Gemini 7d",
          scope: "other",
          usedPercent: 0,
        },
        {
          id: "gemini-5h",
          label: "Gemini 5-hour",
          short: "Gemini 5h",
          scope: "other",
          usedPercent: 0,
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

  test("a used window says how much and when it resets", () => {
    const used = {
      groups: [
        {
          displayName: "Gemini Models",
          buckets: [
            {
              bucketId: "gemini-5h",
              window: "5h",
              remainingFraction: 0.25,
              resetTime: "2026-11-24T12:00:00Z",
            },
            { bucketId: "gemini-weekly", window: "weekly", remainingFraction: 0.5, disabled: true },
          ],
        },
      ],
    };
    expect(agyQuota(used, ASKED).windows).toEqual([
      {
        id: "gemini-5h",
        label: "Gemini 5-hour",
        short: "Gemini 5h",
        scope: "other",
        usedPercent: 75,
        resetsAt: Date.parse("2026-11-24T12:00:00Z"),
      },
    ]);
  });

  test("an answer that doesn't fit is no limits", () => {
    for (const changed of [
      { groups: "Gemini" },
      { groups: [{ buckets: [{ bucketId: "gemini-5h", remainingFraction: "1" }] }] },
      { buckets: [{ remainingFraction: 1 }] },
      null,
      "quota",
    ])
      expect(agyQuota(changed, ASKED)).toEqual(NO_LIMITS);
  });
});

/** A home with `agy`'s token file, a network that answers `answer`, and what was asked. */
const reader = Effect.fn("LimitsTest.reader")(function* (options: {
  token?: { expiry: string };
  answer?: () => Response | Promise<Response>;
  platform?: NodeJS.Platform;
  /** The system keyring's entry for `agy`, as go-keyring keeps it there. */
  keyring?: string;
}) {
  const home = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "agy-limits-"))),
    (folder) => Effect.promise(() => rm(folder, { recursive: true, force: true })),
  );
  const stored = (expiry: string) =>
    JSON.stringify({
      token: { access_token: "made-up-access", refresh_token: "made-up-refresh", expiry },
      auth_method: "oauth-personal",
    });
  if (options.token)
    yield* Effect.promise(async () => {
      await mkdir(dirname(join(home, TOKEN_FILE)), { recursive: true });
      await writeFile(join(home, TOKEN_FILE), stored(options.token?.expiry ?? ""));
    });
  const asked: { url: string; init: RequestInit | undefined }[] = [];
  const logs: string[] = [];
  const limits = yield* makeAgyLimits({
    home,
    platform: options.platform ?? "linux",
    arch: "arm64",
    fetch: async (url, init) => {
      asked.push({ url: String(url), init });
      return (options.answer ?? (() => Response.json(summary)))();
    },
    keyring: () =>
      options.keyring === undefined
        ? Effect.die("No keyring here")
        : Effect.succeed(
            (options.platform ?? "linux") === "darwin"
              ? `go-keyring-base64:${Buffer.from(stored(options.keyring)).toString("base64")}`
              : stored(options.keyring),
          ),
    log: (text) => void logs.push(text),
  });
  return { limits, asked, logs };
});

const LATER = "2026-11-24T10:10:00Z";

it.effect(
  "a turn's end asks Google's quota address with agy's token and user agent, and reads its windows",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(ASKED);
      const { limits, asked, logs } = yield* reader({ token: { expiry: LATER } });
      const reading = yield* limits("turn");
      expect(reading?.windows.map((window) => window.label)).toEqual([
        "Gemini 7-day",
        "Gemini 5-hour",
        "Claude & GPT 7-day",
        "Claude & GPT 5-hour",
      ]);
      expect(asked).toHaveLength(1);
      expect(asked[0]?.url).toBe(QUOTA_URL);
      expect(asked[0]?.url).toBe(
        "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary",
      );
      expect(asked[0]?.init).toMatchObject({
        method: "POST",
        redirect: "manual",
        body: "{}",
        headers: {
          Authorization: "Bearer made-up-access",
          "User-Agent":
            "antigravity/hub/2.24.0 (aidev_client; os_type=linux; arch=arm64; cl=963137146)",
        },
      });
      expect(logs).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect("two reads at once ask once, and both get its reading", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(ASKED);
    let answer = () => {};
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const { limits, asked } = yield* reader({
      token: { expiry: LATER },
      answer: async () => {
        await answered;
        return Response.json(summary);
      },
    });
    const first = yield* Effect.forkScoped(limits("turn"));
    const second = yield* Effect.forkScoped(limits("open"));
    yield* Effect.yieldNow;
    answer();
    const [one, two] = [yield* Fiber.join(first), yield* Fiber.join(second)];
    expect(asked).toHaveLength(1);
    expect(two).toEqual(one);
    expect(one?.windows).toHaveLength(4);
  }).pipe(Effect.scoped),
);

it.effect(
  "an expired token asks nothing, shows nothing, logs once; a conversation opening doesn't read again, a turn's end does",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(LATER) + 3_600_000);
      const { limits, asked, logs } = yield* reader({ token: { expiry: LATER } });
      expect(yield* limits("turn")).toEqual(NO_LIMITS);
      expect(yield* limits("open")).toBeUndefined();
      expect(yield* limits("turn")).toEqual(NO_LIMITS);
      expect(asked).toEqual([]);
      expect(logs).toEqual([
        "Antigravity's limits aren't shown: agy's sign-in has expired; its next turn renews it",
      ]);
    }).pipe(Effect.scoped),
);

it.effect(
  "a refusal, an unreachable address or a changed answer shows nothing, and the log never holds the token",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(ASKED);
      for (const [answer, said] of [
        [() => new Response("denied made-up-access", { status: 401 }), "answered 401"],
        [() => Promise.reject(new Error("made-up-access offline")), "couldn't be reached"],
        [() => Response.json({ groups: "changed" }), "held no limit"],
      ] as const) {
        const { limits, logs } = yield* reader({ token: { expiry: LATER }, answer });
        expect(yield* limits("turn")).toEqual(NO_LIMITS);
        expect(logs).toHaveLength(1);
        expect(logs[0]).toContain(said);
        expect(logs.join("\n")).not.toContain("made-up");
      }
    }).pipe(Effect.scoped),
);

it.effect("on Linux with no token file, agy's sign-in is read from the system keyring", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(ASKED);
    const { limits, asked } = yield* reader({ keyring: LATER });
    expect((yield* limits("turn"))?.windows).toHaveLength(4);
    expect(asked[0]?.init?.headers).toMatchObject({ Authorization: "Bearer made-up-access" });
  }).pipe(Effect.scoped),
);

it.effect("on Windows, where Matter runs no agy, no keyring is read", () =>
  Effect.gen(function* () {
    const failure = yield* systemKeyring("win32")().pipe(Effect.flip);
    expect(failure.why).toBe("Matter reads no keyring on win32");
  }),
);
// What `gdbus call … SearchItems` printed on this machine, its item's number changed.
const FOUND = "([objectpath '/org/freedesktop/secrets/collection/login/7'], @ao [])\n";

test("Secret Service's search, as gdbus prints it: how many items are unlocked and locked", () => {
  expect(searched(FOUND)).toEqual({ unlocked: 1, locked: 0 });
  expect(
    searched("(@ao [], [objectpath '/org/freedesktop/secrets/collection/login/7', '/x/8'])"),
  ).toEqual({ unlocked: 0, locked: 2 });
  expect(searched("(@ao [], @ao [])")).toEqual({ unlocked: 0, locked: 0 });
  for (const other of [
    "",
    "Error: GDBus.Error:org.freedesktop.DBus.Error.ServiceUnknown",
    "([], [])x",
  ])
    expect(searched(other)).toBeUndefined();
});

it.effect(
  "the keyring is read only where agy's item is unlocked: a locked one is never unlocked, which would ask the person",
  () =>
    Effect.gen(function* () {
      const secret = '{"token":{"access_token":"made-up-access"}}';
      const read = () => Effect.succeed(secret);
      expect(yield* secretServiceSecret({ search: () => Effect.succeed(FOUND), read })).toBe(
        secret,
      );
      for (const [answer, said] of [
        ["(@ao [], [objectpath '/org/freedesktop/secrets/collection/login/7'])", "locked"],
        ["(@ao [], @ao [])", "isn't in the keyring"],
        ["Error: no session bus", "couldn't ask"],
      ] as const) {
        const failure = yield* secretServiceSecret({
          search: () => Effect.succeed(answer),
          read,
        }).pipe(Effect.flip);
        expect(failure.why).toContain(said);
        expect(failure.why).not.toContain("made-up");
      }
    }),
);

it.effect(
  "on macOS with no token file, agy's sign-in is read from the Keychain as go-keyring keeps it",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(ASKED);
      const { limits, asked } = yield* reader({ platform: "darwin", keyring: LATER });
      expect((yield* limits("turn"))?.windows).toHaveLength(4);
      expect(asked[0]?.init?.headers).toMatchObject({ Authorization: "Bearer made-up-access" });
    }).pipe(Effect.scoped),
);
