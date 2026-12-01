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
import { makeOpenCodeDriver } from "../src/agent/drivers/opencode.ts";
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
  "the server is reached with the password it made, its events read whole, and it ends with its scope",
  () =>
    Effect.gen(function* () {
      const { layer, recorded } = serverWith({ ...process.env, OPENCODE_PASSWORD: "inherited" });
      const scope = yield* Scope.make();
      const connection = yield* OpenCodeServer.use((server) => server.start(process.cwd())).pipe(
        Effect.provide(layer),
        Scope.provide(scope),
      );
      const [pid] = [...recorded];
      expect(pid).toBeDefined();
      const reply = yield* connection.request("POST", "/api/session", { title: "x" });
      expect(reply).toEqual({
        status: 200,
        body: {
          method: "POST",
          url: "/api/session",
          body: '{"title":"x"}',
          args: ["serve", "--hostname=127.0.0.1", "--port=0"],
          // No password reaches the server's commands.
          env: [],
        },
      });
      expect(yield* Stream.runCollect(connection.events.pipe(Stream.take(2)))).toEqual([
        { type: "server.connected", data: {} },
        { type: "session.idle", data: { sessionID: "ses_a" } },
      ]);
      yield* Scope.close(scope, Exit.void);
      expect(recorded.size).toBe(0);
      expect(alive(pid ?? 0)).toBe(false);
    }),
);

it.live(
  "a session's server is handed the quarks' skills folders as a configuration layer of its own, over the person's, which keep loading",
  () =>
    Effect.gen(function* () {
      const { layer } = serverWith(process.env);
      const skills = ["/home/q/projects/skills", "/home/q/pdf/skills"];
      const scope = yield* Scope.make();
      const connection = yield* OpenCodeServer.use((server) =>
        server.start(process.cwd(), { skills }),
      ).pipe(Effect.provide(layer), Scope.provide(scope));
      const reply = yield* connection.request("GET", "/api/x");
      const body = reply.body as { env: string[]; config?: string };
      expect(JSON.parse(body.config ?? "{}")).toEqual({ skills });
      // Only the layer: no person's config is replaced or turned off.
      expect(body.env).not.toContain("OPENCODE_CONFIG");
      expect(body.env).not.toContain("OPENCODE_CONFIG_DIR");
      yield* Scope.close(scope, Exit.void);
      // A server with no quarks' skills has no layer of Matter's.
      const bare = yield* Scope.make();
      const none = yield* OpenCodeServer.use((server) => server.start(process.cwd())).pipe(
        Effect.provide(layer),
        Scope.provide(bare),
      );
      expect((yield* none.request("GET", "/api/x")).body).not.toHaveProperty("config");
      yield* Scope.close(bare, Exit.void);
    }),
);

it.live(
  "the person's own inline configuration loads as they wrote it, with the quarks' folders added to its skills, and a folder's path is data OpenCode never expands",
  () =>
    Effect.gen(function* () {
      const theirs = JSON.stringify({
        model: "anthropic/claude-x",
        skills: ["~/my-skills"],
        instructions: ["{env:HOME}/rules.md"],
      });
      const skills = ["/tmp/Matter {env:REVIEW_UNSET}/installed/q/skills"];
      const configOf = (inherited: string | undefined) =>
        Effect.gen(function* () {
          const { layer } = serverWith({
            ...process.env,
            ...(inherited === undefined ? {} : { OPENCODE_CONFIG_CONTENT: inherited }),
          });
          const scope = yield* Scope.make();
          const connection = yield* OpenCodeServer.use((server) =>
            server.start(process.cwd(), { skills }),
          ).pipe(Effect.provide(layer), Scope.provide(scope));
          const body = (yield* connection.request("GET", "/api/x")).body as { config?: string };
          yield* Scope.close(scope, Exit.void);
          return body.config ?? "";
        });
      const merged = yield* configOf(theirs);
      expect(JSON.parse(merged)).toEqual({
        model: "anthropic/claude-x",
        skills: ["~/my-skills", ...skills],
        instructions: ["{env:HOME}/rules.md"],
      });
      // Their template is left for OpenCode to expand; the folder's braces never read as one.
      expect(merged).toContain("{env:HOME}");
      expect(merged).not.toContain("{env:REVIEW_UNSET}");
      // A configuration Matter can't read as JSON loads exactly as given, with no folders.
      const commented = '{ // mine\n  "model": "x" }';
      expect(yield* configOf(commented)).toBe(commented);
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

it.live("the driver uses the shared process launcher for its configured binary", () =>
  Effect.gen(function* () {
    const driver = yield* makeOpenCodeDriver({
      binary: "/missing-matter-opencode",
      version: "2.2.6",
      env: {},
    });
    const failure = yield* Effect.flip(driver.identity);
    expect(failure._tag).toBe("ENGINE_START_FAILED");
  }).pipe(Effect.provide(engineLauncherLayer({ owned() {}, released() {} }))),
);

it.live("the port its server listens at is said for the server's life, and let go as it ends", () =>
  Effect.gen(function* () {
    const { layer } = serverWith(process.env);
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
    expect((yield* connection.request("GET", "/global/health")).status).toBe(200);
    expect(listening.size).toBe(1);
    yield* Scope.close(scope, Exit.void);
    expect(listening.size).toBe(0);
  }),
);
