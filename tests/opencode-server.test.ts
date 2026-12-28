// OpenCode's server as the driver starts it, through Matter's launcher, with
// a stand-in for `opencode serve` (`fixtures/opencode/serve.mjs`).
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { expect } from "vitest";
import { OpenCodeServer, serverLayer } from "../src/agent/drivers/opencode-server.ts";
import { EnginePorts } from "../src/agent/engine-ports.ts";
import { engineLauncherLayer } from "../src/agent/engine-process.ts";

const serve = {
  command: process.execPath,
  args: [join(import.meta.dirname, "fixtures", "opencode", "serve.mjs")],
  version: "2.2.6",
};

const serverWith = (env: NodeJS.ProcessEnv) => {
  const recorded = new Set<number>();
  const layer = serverLayer(serve, env).pipe(
    Layer.provide(
      engineLauncherLayer({
        owned: ({ pid }) => {
          recorded.add(pid);
        },
        released: (identities) => {
          for (const { pid } of identities) recorded.delete(pid);
        },
      }),
    ),
  );
  return { layer, recorded };
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

it.live(
  "the server is reached with the password it made, its events read whole, and its process and port end with its scope",
  () =>
    Effect.gen(function* () {
      const { layer, recorded } = serverWith({ ...process.env, OPENCODE_PASSWORD: "inherited" });
      const listening = new Set<number>();
      const said = (port: number) =>
        Effect.acquireRelease(
          Effect.sync(() => void listening.add(port)),
          () => Effect.sync(() => void listening.delete(port)),
        );
      const scope = yield* Scope.make();
      const connection = yield* OpenCodeServer.use((server) => server.start(process.cwd())).pipe(
        Effect.provide(layer),
        Effect.provideService(EnginePorts, said),
        Scope.provide(scope),
      );
      const [pid] = [...recorded];
      expect(pid).toBeDefined();
      expect(listening.size).toBe(1);
      const reply = yield* connection.request("POST", "/api/session", { title: "x" });
      expect(reply).toEqual({
        status: 200,
        body: {
          method: "POST",
          url: "/api/session",
          body: '{"title":"x"}',
          args: ["serve", "--hostname=127.0.0.1", "--port=0"],
          // No password reaches the server's commands.
          env: ["OPENCODE_CONFIG_CONTENT"],
          config: '{"automations":false}',
        },
      });
      expect(yield* Stream.runCollect(connection.events.pipe(Stream.take(2)))).toEqual([
        { type: "server.connected", data: {} },
        { type: "session.idle", data: { sessionID: "ses_a" } },
      ]);
      yield* Scope.close(scope, Exit.void);
      expect(recorded.size).toBe(0);
      expect(listening.size).toBe(0);
      expect(alive(pid ?? 0)).toBe(false);
    }),
);

it.live("a server that ends before it listens is a failed start, saying how it ended", () =>
  Effect.gen(function* () {
    const { layer, recorded } = serverWith({ ...process.env, FAKE_SERVE: "exit" });
    const failure = yield* Effect.flip(
      Effect.scoped(OpenCodeServer.use((server) => server.start(process.cwd()))).pipe(
        Effect.provide(layer),
      ),
    );
    expect(failure).toMatchObject({
      _tag: "ENGINE_START_FAILED",
      detail: { report: "it exited with code 3" },
    });
    expect(recorded.size).toBe(0);
  }),
);
