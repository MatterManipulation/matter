import { it } from "@effect/vitest";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect } from "vitest";
import type { EngineCommand } from "../src/agent/engine-command.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { sessionHarness } from "./session-harness.ts";

/** A sign-in command the test scripts: what it prints, what it is typed, how it exits. */
const signInProcess = Effect.gen(function* () {
  const said = yield* Queue.unbounded<string, Cause.Done>();
  const started = yield* Deferred.make<void>();
  const exit = yield* Deferred.make<number | null>();
  const written: string[] = [];
  const process: EngineCommand = {
    output: Stream.fromQueue(said),
    write: (text) =>
      Effect.sync(() => {
        written.push(text);
      }),
    exited: Deferred.await(exit),
  };
  return {
    start: Deferred.succeed(started, undefined).pipe(Effect.as(process)),
    written,
    listening: Deferred.await(started),
    output: (text: string) => Queue.offer(said, text),
    /** It exits, its output closed first, as a process's is. */
    finish: (code: number) => Queue.end(said).pipe(Effect.andThen(Deferred.succeed(exit, code))),
  };
});

it.effect("a signed-out engine stops at sign-in, and signing in reconnects", () =>
  Effect.gen(function* () {
    const login = yield* signInProcess;
    let signedIn = false;
    const h = yield* sessionHarness(
      {
        identity: Effect.sync(() =>
          signedIn ? { signedIn: true, label: "Test account" } : { signedIn: false },
        ),
      },
      { signIn: login.start },
    );
    yield* h.session.open();
    expect((yield* h.session.view).connection).toEqual({ state: "needsSignIn" });
    expect((yield* h.session.view).auth).toEqual({ state: "signedOut" });
    expect(h.setup.view.identity).toEqual({ signedIn: false });
    const signing = yield* Effect.forkScoped(h.setup.signIn());
    yield* login.listening;
    yield* login.output(
      "Opening browser…\nIf the browser didn't open, visit: https://claude.com/cai/oauth/authorize?x=1.\nPaste code here if prompted >",
    );
    yield* h.whenView(() => h.setup.view.signIn.state === "running" && !!h.setup.view.signIn.url);
    expect(h.setup.view.signIn).toMatchObject({
      state: "running",
      url: "https://claude.com/cai/oauth/authorize?x=1",
      acceptsCode: true,
    });
    yield* h.setup.submitCode("abc123 ");
    expect(login.written).toEqual(["abc123\n"]);
    signedIn = true;
    yield* login.finish(0);
    yield* Fiber.join(signing);
    expect((yield* h.session.view).connection).toEqual({ state: "ready" });
    expect((yield* h.session.view).auth).toMatchObject({ state: "signedIn" });
  }),
);

it.effect("a closed conversation never connects again: not when opened, nor once signed in", () =>
  Effect.gen(function* () {
    const login = yield* signInProcess;
    const h = yield* sessionHarness({}, { signIn: login.start });
    yield* h.session.close("Another engine was chosen");
    yield* h.session.open();
    const signing = yield* Effect.forkScoped(h.setup.signIn());
    yield* login.listening;
    yield* login.finish(0);
    yield* Fiber.join(signing);
    yield* h.session.reconnect();
    expect(yield* Queue.size(h.engine.opened)).toBe(0);
    expect((yield* h.session.view).connection).toEqual({ state: "stopped" });
  }),
);

it.effect("a sign-in that can't start says why, with its guidance", () =>
  Effect.gen(function* () {
    const refused = matterFailureOf({
      code: "PROCESS_NOT_CONTAINED",
      message: "Windows refused its group",
      guidance: "Restart Matter.",
    });
    const h = yield* sessionHarness({}, { signIn: Effect.fail(refused) });
    yield* h.setup.signIn();
    expect(h.setup.view.signIn).toEqual({
      state: "failed",
      problem: {
        code: "PROCESS_NOT_CONTAINED",
        message: "Windows refused its group",
        guidance: "Restart Matter.",
      },
    });
  }),
);

it.effect(
  "a failed sign-in says only that, and the log what it last printed, never a link, token or code",
  () =>
    Effect.gen(function* () {
      for (const [output, said] of [
        [
          "Opening browser to sign in…\nIf the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true&state=Zx8yQ2kL0pW3\nPaste code here if prompted > OAuth error: Invalid code kX9vQ2mP7rT4wY8zA1bC3dE5#a1B2c3D4e5F6g7H8i9J0k\n",
          "Paste code here if prompted > OAuth error: Invalid code …#…",
        ],
        [
          "Starting local login server on http://localhost:1455.\n\u001b[31mError logging in: Token exchange failed: token endpoint returned status 400 Bad Request\u001b[0m\n",
          "Error logging in: Token exchange failed: token endpoint returned status 400 Bad Request",
        ],
        ["", ""],
      ]) {
        const login = yield* signInProcess;
        const h = yield* sessionHarness({}, { signIn: login.start });
        const signing = yield* Effect.forkScoped(h.setup.signIn());
        yield* login.listening;
        yield* login.output(output ?? "");
        yield* login.finish(1);
        yield* Fiber.join(signing);
        expect(h.setup.view.signIn).toEqual({
          state: "failed",
          problem: { code: "SIGN_IN_FAILED", message: expect.any(String) },
        });
        const message =
          h.setup.view.signIn.state === "failed" ? h.setup.view.signIn.problem.message : "";
        for (const printed of ["OAuth", "localhost", "Token exchange", "1)", "exited"])
          expect(message).not.toContain(printed);
        expect(h.logs.join("\n")).toContain(said);
        for (const secret of ["Zx8yQ2kL0pW3", "kX9vQ2mP7rT4wY8zA1bC3dE5", "https://"])
          expect(h.logs.join("\n")).not.toContain(secret);
      }
    }),
);

it.effect("a sign-in that failed is past once the engine says someone is signed in", () =>
  Effect.gen(function* () {
    const login = yield* signInProcess;
    const h = yield* sessionHarness({}, { signIn: login.start });
    const signing = yield* Effect.forkScoped(h.setup.signIn());
    yield* login.listening;
    yield* login.finish(1);
    yield* Fiber.join(signing);
    expect(h.setup.view.signIn).toMatchObject({ state: "failed" });
    yield* h.session.reconnect();
    expect((yield* h.session.view).connection).toEqual({ state: "ready" });
    yield* h.whenView(() => h.setup.view.signIn.state === "idle");
    expect(h.setup.view.signIn).toEqual({ state: "idle" });
  }),
);

it.effect(
  "a conversation's signed-in account stays with the engine after the conversation leaves",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({
        identity: Effect.succeed({ signedIn: true, label: "Claude account" }),
      });
      yield* h.session.open();
      expect(h.setup.view.identity).toEqual({ signedIn: true, label: "Claude account" });
      yield* h.session.close("Moved to Codex");
      expect(h.setup.view.identity).toEqual({ signedIn: true, label: "Claude account" });
    }),
);

it.effect(
  "a sign-in, or a read that finds someone after one found nobody, leaves a conversation at work going and connects one at rest again",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.open();
      const first = yield* h.opened;
      yield* h.session.send({ text: "Build it" });
      const turn = yield* Queue.take(first.prompts);
      yield* h.whenView((view) => view.running);
      // At work: the turn and its connection go on.
      yield* h.session.signedIn();
      expect((yield* h.session.view).running).toBe(true);
      expect(yield* Queue.size(h.engine.opened)).toBe(0);
      yield* h.finish(first, turn.turn);
      yield* h.whenView((view) => !view.running);
      // At rest: it connects again, as whoever signed in.
      yield* h.session.signedIn();
      yield* h.opened;
      expect((yield* h.session.view).connection).toEqual({ state: "ready" });
    }),
);
