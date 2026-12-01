import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { expectTypeOf, test } from "vitest";
import type {
  AppServerFailure,
  AppToolFailure,
  DriverHost,
  DriverSession,
  EngineDriver,
  EngineEnded,
  EngineEvent,
  EngineFailure,
  McpApps,
  OpenFailure,
  SessionStart,
  SteerOutcome,
} from "../src/agent/drivers/engine.ts";
import { ModeRefused } from "../src/agent/drivers/engine.ts";

// These fail `pnpm typecheck`, not the run: each `@ts-expect-error` is a line
// the contract must refuse.

test("a driver and a session need every required member, and opening needs a scope", () => {
  expectTypeOf<ReturnType<EngineDriver["open"]>>().toEqualTypeOf<
    Effect.Effect<DriverSession, OpenFailure, Scope.Scope>
  >();
  // @ts-expect-error every engine forks
  const noFork = (driver: Omit<EngineDriver, "fork">): EngineDriver => driver;
  // @ts-expect-error every engine gives one tool-free answer
  const noGenerate = (driver: Omit<EngineDriver, "generate">): EngineDriver => driver;
  // @ts-expect-error a driver without open cannot run a conversation
  const noOpen = (driver: Omit<EngineDriver, "open">): EngineDriver => driver;
  // @ts-expect-error every driver says whether a decline carries its reason
  const noNotes = (driver: Omit<EngineDriver, "declineNotes">): EngineDriver => driver;
  // @ts-expect-error every driver reads its catalogue without a session
  const noCatalogue = (driver: Omit<EngineDriver, "catalogue">): EngineDriver => driver;
  // @ts-expect-error prompting is required
  const noPrompt = (session: Omit<DriverSession, "prompt">): DriverSession => session;
  // @ts-expect-error a session without its events reports nothing
  const noEvents = (session: Omit<DriverSession, "events">): DriverSession => session;
  // @ts-expect-error every engine takes a message into its running turn
  const noSteer = (session: Omit<DriverSession, "steer">): DriverSession => session;
  // @ts-expect-error every engine compacts
  const noCompact = (session: Omit<DriverSession, "compact">): DriverSession => session;
  void [noOpen, noNotes, noCatalogue, noPrompt, noEvents, noFork, noGenerate, noSteer, noCompact];
  const bare = (
    session: Omit<DriverSession, "underCall" | "stopSubagent" | "implement" | "mcpApps">,
  ): DriverSession => session;
  void bare;
});

test("events and each operation's failures are closed", () => {
  // @ts-expect-error a driver cannot introduce a native event into Matter's event stream
  const event: EngineEvent = { kind: "native-surprise", data: {} };
  // @ts-expect-error the closed event union also constrains streams produced by a driver
  const events: DriverSession["events"] = Stream.succeed({ kind: "native-surprise" });
  // @ts-expect-error raw errors belong in the defect channel, never the declared failures
  const failure: EngineFailure = new Error("native failure");
  // This negative type probe deliberately returns a failure outside the session's declared union.
  // @ts-expect-error a session method cannot add an undeclared failure
  // @effect-diagnostics-next-line missingEffectError:off
  const prompt: DriverSession["prompt"] = () => Effect.fail({ _tag: "NATIVE_ERROR" });
  // This negative type probe deliberately returns setMode's refusal from prompt.
  // @ts-expect-error a prompt fails only as a prompt can: a mode's refusal is setMode's
  // @effect-diagnostics-next-line missingEffectError:off
  const refused: DriverSession["prompt"] = () => Effect.fail(new ModeRefused({ message: "No" }));
  void [event, events, failure, prompt, refused];
  expectTypeOf<Stream.Error<DriverSession["events"]>>().toEqualTypeOf<EngineEnded>();
  expectTypeOf<Effect.Error<DriverSession["catalogue"]>>().toEqualTypeOf<never>();
  expectTypeOf<NonNullable<DriverSession["steer"]>>().returns.toEqualTypeOf<
    Effect.Effect<SteerOutcome>
  >();
  // Every operation's failure is one the wire schema carries.
  expectTypeOf<OpenFailure | AppToolFailure | AppServerFailure>().toExtend<EngineFailure>();
});

test("an app's call fails as the driver or its caller's decision does, and no other way", () => {
  class Declined {
    readonly _tag = "DECLINED";
  }
  const call = (apps: McpApps) =>
    apps.callTool("server", "digest", "tool", {}, () => Effect.fail(new Declined()));
  expectTypeOf<Effect.Error<ReturnType<typeof call>>>().toEqualTypeOf<AppToolFailure | Declined>();
});

test("a subagent runs on one of the four engines", () => {
  const nativeSubagent: EngineEvent = {
    kind: "subagent",
    call: "call",
    state: "running",
    runs: { engine: "opencode" },
  };
  const other: EngineEvent = {
    kind: "subagent",
    call: "c",
    state: "running",
    // @ts-expect-error an engine is one of the four
    runs: { engine: "cursor" },
  };
  void [nativeSubagent, other];
});

test("lifetimes are scopes, and what the old interface stored twice is gone", () => {
  expectTypeOf<
    Extract<"signal" | "from" | "catalogue", keyof SessionStart>
  >().toEqualTypeOf<never>();
  expectTypeOf<Extract<"close" | "track" | "fork", keyof DriverSession>>().toEqualTypeOf<never>();
  expectTypeOf<Extract<"event" | "ended", keyof DriverHost>>().toEqualTypeOf<never>();
  expectTypeOf<
    Extract<"steers" | "compacts", keyof Effect.Success<DriverSession["catalogue"]>>
  >().toEqualTypeOf<never>();
  expectTypeOf<Parameters<DriverHost["approve"]>>().toEqualTypeOf<
    [request: Parameters<DriverHost["approve"]>[0]]
  >();
});
