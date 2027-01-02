// What Matter's agent service gives OpenCode: its skills as copies, and what its own conversations begun before are told.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import { expect, onTestFinished, test, vi } from "vitest";
import { opencodeSkillCopies } from "../src/agent/drivers/opencode-skill-copies.ts";
import { engineSpec } from "../src/agent/engines.ts";
import type { FromAgent, ToAgent } from "../src/agent/protocol.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { quarkCallLine } from "../src/sdk/quark-call.ts";
import { fakeEngine } from "./fake-engine.ts";
import { textOf } from "./session-harness.ts";
import { tempFolder } from "./temp-folder.ts";

const wire = vi.hoisted(() => ({
  sent: (_message: unknown): void => {},
  driver: undefined as unknown,
}));
vi.mock("../src/agent/agent-wire.ts", () => ({
  send: (message: unknown) => wire.sent(message),
  log: { write: () => {} },
}));
// The real runtime, but for the engine's own program.
vi.mock(import("../src/agent/engine-runtime.ts"), async (original) => {
  const real = await original();
  return {
    ...real,
    makeEngineRuntime: ((options) =>
      Effect.map(real.makeEngineRuntime(options), (runtime) => ({
        ...runtime,
        driver: () => Effect.succeed(wire.driver),
      }))) as typeof real.makeEngineRuntime,
  };
});

test.runIf(process.platform !== "win32")(
  "OpenCode's conversation begun before starts with copies of the skills, none from before Matter started, and hears what its driver says of its tools",
  async () => {
    const home = await tempFolder("opencode-in-agent");
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(home, path)), { recursive: true });
      writeFileSync(join(home, path), text);
      return join(home, path);
    };
    // None of this computer's engines is looked for.
    const bin = await tempFolder("opencode-in-agent-bin");
    writeFileSync(join(bin, "opencode"), "#!/bin/sh\necho 99.0.0\n", { mode: 0o755 });
    vi.stubEnv("PATH", bin);
    vi.stubEnv("HOME", home);
    onTestFinished(() => void vi.unstubAllEnvs());
    const { modes } = engineSpec("opencode");
    const stale = write("cache/opencode-skills/old/draw/SKILL.md", "From before.");
    write("agent/engine.json", '{"engine":"opencode"}');
    write(
      "agent/session.opencode.json",
      JSON.stringify({
        origin: { kind: "resume", session: "ses_1" },
        seen: null,
        choices: {},
        mode: modes.asks,
      }),
    );
    write("a1/quark.json", '{"id":"draw","operations":[{}],"skills":[{"name":"draw"}]}');
    write("a1/skills/draw/SKILL.md", "---\nname: draw\n---\n\nRead first.\n");

    const scope = await Effect.runPromise(Scope.make());
    const engine = await Effect.runPromise(
      fakeEngine({
        engine: "opencode",
        catalogue: {
          mode: modes.asks,
          modes: Object.values(modes).map((id) => ({ id, name: id })),
          options: [],
          commands: [],
          images: false,
        },
      }).pipe(Scope.provide(scope)),
    );
    wire.driver = { ...engine.driver, announced: "Your tools have moved." };

    const { makeAgent } = await import("../src/agent/agent-service.ts");
    const files = await Effect.runPromise(
      Layer.buildWithScope(HomeFiles.layer.pipe(Layer.provide(Home.opened(home))), scope),
    );
    const agent = await Effect.runPromise(
      makeAgent(
        { type: "start", home, mcp: { url: "http://127.0.0.1:9/mcp", token: "test" }, person: {} },
        () => Effect.void,
      ).pipe(Effect.provide(files), Scope.provide(scope)),
    );
    onTestFinished(() =>
      Effect.runPromise(agent.quit().pipe(Effect.ensuring(Scope.close(scope, Exit.void)))),
    );
    const handle = (message: ToAgent) => Effect.runPromise(agent.handle(message));
    wire.sent = (message) => {
      const { type, id } = message as Extract<FromAgent, { type: "quark-skills" }>;
      if (type === "quark-skills") void handle({ type, id, folders: [join(home, "a1", "skills")] });
    };
    expect(existsSync(stale)).toBe(false);

    await handle({
      type: "conversation",
      id: "c-1",
      to: { kind: "matter" },
      item: { kind: "window", request: { op: "send", id: "m-1", text: "Go on" } },
    });
    const opened = await Effect.runPromise(Queue.take(engine.opened));

    const copy = join(opencodeSkillCopies(home), "a1");
    expect(opened.start.skills).toEqual([copy]);
    expect(readFileSync(join(copy, "draw", "SKILL.md"), "utf8")).toContain(quarkCallLine("draw"));
    const prompt = await Effect.runPromise(Queue.take(opened.prompts));
    expect(textOf(prompt)).toContain("Your tools have moved.");
  },
);
