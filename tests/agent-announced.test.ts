import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import { beforeAll, expect, onTestFinished, test, vi } from "vitest";
import type { EngineDriver } from "../src/agent/drivers/engine.ts";
import type { FromAgent, ToAgent } from "../src/agent/protocol.ts";
import { changeSession } from "../src/home/agent-sessions.ts";
import { saveAgentSettings } from "../src/home/agent-settings.ts";
import { matterConversation, saveEngine } from "../src/home/conversation-files.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { MATTER_INSTRUCTIONS, MATTER_TOLD } from "../src/sdk/matter-instructions.ts";
import { type FakeConnection, fakeEngine } from "./fake-engine.ts";
import { inHome } from "./home.ts";
import { textOf } from "./session-harness.ts";
import { tempFolder } from "./temp-folder.ts";

// Matter's real agent service on the real Codex and Pi drivers, but for the
// sessions they open, which the fake engine holds.
const opens = vi.hoisted(() => ({ with: undefined as EngineDriver["open"] | undefined }));
const main = vi.hoisted(() => ({ heard: (_message: FromAgent) => {} }));
vi.mock("../src/agent/agent-wire.ts", () => ({
  send: (message: FromAgent) => main.heard(message),
  log: { write: () => {} },
}));
const faked = (driver: EngineDriver): EngineDriver => ({
  ...driver,
  ...(opens.with ? { open: opens.with } : {}),
  identity: Effect.succeed({ signedIn: true }),
});
vi.mock("../src/agent/drivers/codex.ts", async (original) => {
  const real = await original<typeof import("../src/agent/drivers/codex.ts")>();
  return {
    ...real,
    codexDriver: (config: Parameters<typeof real.codexDriver>[0]) =>
      Effect.map(real.codexDriver(config), faked),
  };
});
vi.mock("../src/agent/drivers/pi.ts", async (original) => {
  const real = await original<typeof import("../src/agent/drivers/pi.ts")>();
  return {
    ...real,
    piDriver: (config: Parameters<typeof real.piDriver>[0]) =>
      Effect.map(real.piDriver(config), faked),
  };
});

// Read as the agent's modules load: a home of the test's, with both installed.
beforeAll(async () => {
  const bin = await mkdtemp(join(tmpdir(), "announced-"));
  for (const [engine, version] of [
    ["codex", "codex-cli 0.180.0"],
    ["pi", "1.5.0"],
  ] as const)
    await writeFile(join(bin, engine), `#!/bin/sh\necho "${version}"\n`, { mode: 0o755 });
  vi.stubEnv("PATH", `${bin}:/usr/bin:/bin`);
  vi.stubEnv("HOME", bin);
  return async () => {
    vi.unstubAllEnvs();
    await rm(bin, { recursive: true });
  };
});

/** The first prompt of Matter's agent on `engine`, its conversation taken up
 * again after the person's name changed. */
async function takenUpAgain(engine: "codex" | "pi") {
  const home = await tempFolder("announced-home");
  const conversation = matterConversation(home);
  await inHome(
    home,
    Effect.gen(function* () {
      yield* saveAgentSettings(home, { access: "asks" });
      yield* saveEngine(conversation, engine);
      yield* changeSession(conversation.session(engine), (file) => ({
        ...file,
        origin: { kind: "resume", session: "before" },
        seen: null,
        told: "0".repeat(64),
      }));
    }),
  );
  const scope = await Effect.runPromise(Scope.make());
  const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
    Effect.runPromise(effect.pipe(Scope.provide(scope)));
  const fake = await run(fakeEngine({ engine }));
  opens.with = fake.driver.open;
  const files = await run(Layer.build(HomeFiles.layer.pipe(Layer.provide(Home.opened(home)))));
  const { makeAgent } = await import("../src/agent/agent-service.ts");
  const start: Extract<ToAgent, { type: "start" }> = {
    type: "start",
    home,
    mcp: { url: "http://127.0.0.1:9/mcp", token: "test" },
    person: { name: "Sam" },
  };
  const agent = await run(makeAgent(start, () => Effect.void).pipe(Effect.provide(files)));
  // Main has no quarks: no skills, and no tools that only read.
  main.heard = (message) => {
    if (message.type === "quark-skills")
      void run(agent.handle({ type: "quark-skills", id: message.id, folders: [] }));
    if (message.type === "tool-reads")
      void run(agent.handle({ type: "tool-reads", id: message.id, tools: [], asking: [] }));
  };
  onTestFinished(() =>
    Effect.runPromise(agent.quit().pipe(Effect.ensuring(Scope.close(scope, Exit.void)))),
  );
  await run(
    agent.handle({
      type: "conversation",
      id: "send",
      to: { kind: "matter" },
      item: { kind: "window", request: { op: "send", id: "m1", text: "Hello" } },
    }),
  );
  const connection: FakeConnection = await run(Queue.take(fake.opened));
  return textOf(await run(Queue.take(connection.prompts)));
}

// Stand-in programs are scripts, which Windows doesn't run as an engine's.
test.runIf(process.platform !== "win32").each([
  { engine: "codex", told: 1 },
  { engine: "pi", told: 0 },
] as const)(
  "a conversation on $engine taken up again is told who the person is, and Matter's instructions only as $engine has them: $told times",
  async ({ engine, told }) => {
    const prompt = await takenUpAgain(engine);
    expect(prompt).toContain("Sam");
    expect(prompt).toContain("Hello");
    expect(prompt.split(MATTER_TOLD)).toHaveLength(told + 1);
    expect(prompt).not.toContain(MATTER_INSTRUCTIONS);
  },
);
