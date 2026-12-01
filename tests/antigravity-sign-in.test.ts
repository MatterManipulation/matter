import { readFileSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { describe, expect, test } from "vitest";
import { agyLoginEnv } from "../src/agent/drivers/antigravity-launch.ts";
import { agyLoginCode, agyLoginLink } from "../src/agent/drivers/antigravity-sign-in.ts";
import { type EngineCommand, signInUrl } from "../src/agent/engine-command.ts";
import { ENGINES } from "../src/agent/engines.ts";
import { sessionHarness } from "./session-harness.ts";

// What `agy acp --login` 1.5.15 printed with no display, its link's secrets
// cut (`tests/fixtures/antigravity/README.md`).
const printed = readFileSync(new URL("./fixtures/antigravity/login.txt", import.meta.url), "utf8");
const link = signInUrl(printed) ?? "";
const page = "https://antigravity.google/oauth-callback";

describe("agy's sign-in link and code (recorded)", () => {
  test("the link agy printed is Google's own, for its pasted-code page", () => {
    expect(link).toMatch(/^https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?/);
    expect(agyLoginLink(link)).toBe(true);
  });

  test("a link anywhere else, back to this computer, or with two states is refused", () => {
    for (const other of [
      link.replace("accounts.google.com", "accounts.example.com"),
      link.replace(encodeURIComponent(page), encodeURIComponent("http://127.0.0.1:8080/")),
      link.replace("response_type=code", "response_type=token"),
      `${link}&state=another`,
      link.replace("state=scrubbed-state", "state="),
      `${link}#more`,
    ])
      expect(agyLoginLink(other)).toBe(false);
  });

  test("a code, or the page's address for this sign-in, is typed as it is", () => {
    expect(agyLoginCode(" 4/0AbCd-ef_gh.ij~k ", link)).toBe("4/0AbCd-ef_gh.ij~k");
    const landed = `${page}?code=4%2F0AbCd&state=scrubbed-state`;
    expect(agyLoginCode(landed, link)).toBe(landed);
  });

  test("a line break, another sign-in's page or another page is never typed", () => {
    for (const pasted of [
      "4/0AbCd\nmore",
      `${page}?code=4%2F0AbCd&state=someone-else`,
      `${page}?state=scrubbed-state`,
      `https://example.com/oauth-callback?code=4%2F0AbCd&state=scrubbed-state`,
      "",
    ])
      expect(agyLoginCode(pasted, link)).toBeUndefined();
  });
});

test("Antigravity signs in through Matter by agy's own login, which takes a pasted code", () => {
  expect(ENGINES.antigravity.signIn).toMatchObject({
    kind: "command",
    args: ["acp", "--login"],
    acceptsCode: true,
  });
});

/** A sign-in command the test scripts, as `session-signin.test.ts`'s. */
const signInProcess = Effect.gen(function* () {
  const said = yield* Queue.unbounded<string, Cause.Done>();
  const started = yield* Deferred.make<void>();
  const exit = yield* Deferred.make<number | null>();
  const written: string[] = [];
  const process: EngineCommand = {
    output: Stream.fromQueue(said),
    write: (text) => Effect.sync(() => void written.push(text)),
    exited: Deferred.await(exit),
  };
  return {
    start: Deferred.succeed(started, undefined).pipe(Effect.as(process)),
    written,
    listening: Deferred.await(started),
    output: (text: string) => Queue.offer(said, text),
    finish: (code: number) => Queue.end(said).pipe(Effect.andThen(Deferred.succeed(exit, code))),
  };
});

const checks = { link: agyLoginLink, code: agyLoginCode };

it.effect(
  "agy's link shows, a code that isn't its page's is refused untyped, and its code is typed",
  () =>
    Effect.gen(function* () {
      const login = yield* signInProcess;
      const h = yield* sessionHarness({}, { signIn: login.start, signInChecks: checks });
      const signing = yield* Effect.forkScoped(h.setup.signIn());
      yield* login.listening;
      yield* login.output(printed);
      yield* h.whenView(() => h.setup.view.signIn.state === "running" && !!h.setup.view.signIn.url);
      expect(h.setup.view.signIn).toMatchObject({ state: "running", url: link });
      const refused = yield* h.setup.submitCode("4/0AbCd\nmore").pipe(Effect.flip);
      expect(refused.code).toBe("SIGN_IN_CODE_REFUSED");
      expect(login.written).toEqual([]);
      yield* h.setup.submitCode(" 4/0AbCd ");
      expect(login.written).toEqual(["4/0AbCd\n"]);
      yield* login.finish(0);
      yield* Fiber.join(signing);
      expect(h.setup.view.signIn).toEqual({ state: "idle" });
    }),
);

it.effect("a sign-in link that isn't Google's is never shown, and the sign-in ends failed", () =>
  Effect.gen(function* () {
    const login = yield* signInProcess;
    const h = yield* sessionHarness({}, { signIn: login.start, signInChecks: checks });
    const signing = yield* Effect.forkScoped(h.setup.signIn());
    yield* login.listening;
    yield* login.output(printed.replace("accounts.google.com", "accounts.example.com"));
    yield* Fiber.join(signing);
    expect(h.setup.view.signIn).toEqual({
      state: "failed",
      problem: { code: "SIGN_IN_FAILED", message: expect.any(String) },
    });
    expect(h.logs.join("\n")).not.toContain("example.com");
  }),
);

it.effect(
  "agy's sign-in runs with no display, in a temporary folder of its own that goes with it",
  () =>
    Effect.gen(function* () {
      const temps = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "agy-login-test-"))),
        (folder) => Effect.promise(() => rm(folder, { recursive: true, force: true })),
      );
      const env = yield* Effect.scoped(
        Effect.gen(function* () {
          const env = yield* agyLoginEnv(
            { PATH: "/usr/bin", DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0", HOME: "/home/sam" },
            temps,
          );
          expect(yield* Effect.promise(() => readdir(temps))).toHaveLength(1);
          return env;
        }),
      );
      expect(env).not.toHaveProperty("DISPLAY");
      expect(env).not.toHaveProperty("WAYLAND_DISPLAY");
      expect(env).toMatchObject({ PATH: "/usr/bin", HOME: "/home/sam", PYTHONUNBUFFERED: "1" });
      expect((env.TMPDIR ?? env.TEMP)?.startsWith(temps)).toBe(true);
      expect(yield* Effect.promise(() => readdir(temps))).toEqual([]);
    }).pipe(Effect.scoped),
);
