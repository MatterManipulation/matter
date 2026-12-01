import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { expect, test } from "vitest";
import { engineChoice, engineSpec } from "../src/agent/engines.ts";
import { agentRequestSchema } from "../src/agent/protocol.ts";
import { IPC } from "../src/contract/channels.ts";
import { AppServers } from "../src/home/app-servers.ts";
import { conversationFiles, loadEngine, saveEngine } from "../src/home/conversation-files.ts";
import { STRICT } from "../src/home/file.ts";
import { AgentPreferences, loadAgentPreferences } from "../src/home/preferences.ts";
import { validDescriptor } from "../src/home/quark-agents.ts";
import { Schedules } from "../src/home/schedules.ts";
import { entrySchema } from "../src/home/transcript-schema.ts";
import {
  AGENT_ENGINES,
  AgentEngine,
  agentDescriptorSchema,
  agentEngineSchema,
} from "../src/sdk/agents.ts";
import { atHome, onHome } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

test("every schema that names an engine takes the four and nothing else", () => {
  for (const engine of AGENT_ENGINES) {
    expect(Schema.decodeUnknownSync(AgentEngine)(engine)).toBe(engine);
    expect(Schema.decodeUnknownSync(agentEngineSchema, { onExcessProperty: "error" })(engine)).toBe(
      engine,
    );
    expect(IPC.matterAgent.options.decode([engine])).toEqual([engine]);
    expect(IPC.matterAgent.request.decode([{ type: "choose", engine }])).toEqual([
      { type: "choose", engine },
    ]);
    const descriptor = { name: "Helper", engine, folder: "/work" };
    expect(validDescriptor(descriptor).engine).toBe(engine);
    expect(
      Schema.decodeUnknownSync(agentDescriptorSchema, { onExcessProperty: "error" })(descriptor)
        .engine,
    ).toBe(engine);
    expect(
      Schema.decodeUnknownSync(agentRequestSchema)({ type: "choose", engine }, STRICT),
    ).toEqual({ type: "choose", engine });
    expect(
      Schema.decodeUnknownSync(entrySchema)(
        { kind: "agent", id: "answer", turn: null, at: 0, engine, text: "Hello" },
        STRICT,
      ),
    ).toMatchObject({ engine });
  }
  for (const engine of ["cursor", "acp.kiro", "Claude", ""]) {
    expect(Schema.is(AgentEngine)(engine)).toBe(false);
    expect(
      Result.isSuccess(
        Schema.decodeUnknownResult(agentEngineSchema, { onExcessProperty: "error" })(engine),
      ),
    ).toBe(false);
  }
});

it.effect("new engine identities keep the current conversation and preference formats", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("engine-identities"));
    const files = conversationFiles(home);
    const context = yield* Layer.build(
      onHome(home, Layer.mergeAll(AppServers.layer, Schedules.layer)),
    );
    const servers = yield* Effect.provide(AppServers, context);
    const schedules = yield* Effect.provide(Schedules, context);
    for (const engine of ["opencode", "pi"] as const) {
      yield* atHome(home, saveEngine(files, engine));
      expect(yield* atHome(home, loadEngine(files))).toBe(engine);
      expect(files.session(engine)).toBe(join(home, `session.${engine}.json`));
      yield* AgentPreferences.use((s) =>
        s.save({ fallback: { engine, model: "chosen-model" } }),
      ).pipe(Effect.provide(onHome(home, AgentPreferences.layer)));
      expect((yield* atHome(home, loadAgentPreferences(home))).fallback).toEqual({
        engine,
        model: "chosen-model",
      });
      const server = {
        engine,
        server: "weather",
        identity: { digest: "a".repeat(64), declared: "your settings", reached: "weather" },
      };
      yield* servers.allow(server, yield* servers.revision);
      expect(
        yield* AppServers.use((s) => s.allows(server)).pipe(
          Effect.provide(onHome(home, AppServers.layer)),
        ),
      ).toBe(true);
      expect(IPC.matterAgent.apps.revoke.decode([server])).toEqual([server]);
      const reset = {
        id: "0b6f2a4e-8f7b-4c1e-9d2a-3e5f6a7b8c9d",
        conversation: { kind: "matter" as const },
        repeat: { kind: "reset" as const, at: 1_000, turn: "limited-turn", engine },
        on: true,
        after: 0,
      };
      yield* schedules.change(() => Effect.succeed([reset]));
      expect(
        yield* Schedules.use((s) => s.current).pipe(Effect.provide(onHome(home, Schedules.layer))),
      ).toEqual([reset]);
    }
  }),
);

test("each engine says how a person signs in", () => {
  expect(AGENT_ENGINES.map((engine) => engineChoice(engine).signIn)).toEqual([
    "command",
    "command",
    "none",
    "external",
    "command",
  ]);
  // Claude's and Antigravity's pages show a code to paste when no browser can call back; Codex's has none.
  expect(engineSpec("claude").signIn).toMatchObject({ acceptsCode: true });
  expect(engineSpec("antigravity").signIn).toMatchObject({ acceptsCode: true });
  expect(engineSpec("codex").signIn).toMatchObject({ acceptsCode: false });
});

test("descriptors trim text and retain choices", () => {
  expect(
    Schema.decodeUnknownSync(agentDescriptorSchema, { onExcessProperty: "error" })({
      name: " Probe ",
      engine: "claude",
      folder: "/tmp",
      choices: { model: "one" },
    }),
  ).toEqual({ name: "Probe", engine: "claude", folder: "/tmp", choices: { model: "one" } });
});
