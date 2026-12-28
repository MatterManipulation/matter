// OpenCode 2's server, one per session: `opencode serve` on a free loopback
// port behind the password it makes for itself, spoken to over HTTP, its news read from
// one event stream. It lives as long as the scope that started it.
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { problemText } from "../../sdk/errors.ts";
import { EnginePorts } from "../engine-ports.ts";
import { compareVersions, tooOldLine, updateAdvice } from "../engines.ts";
import {
  EngineEnded,
  EngineLauncher,
  EngineStartFailed,
  EngineTooOld,
  endedReport,
  type Launched,
} from "./engine.ts";
import { OPENCODE_OLDEST } from "./opencode-engine.ts";

/** An answer to one request: its status and its body, parsed when it is JSON. */
const requestJson = (body: unknown) => JSON.stringify(body);

export interface Reply {
  readonly status: number;
  readonly body: unknown;
}

/** A session's server, once it listens. */
export interface Connection {
  /** One request; it fails only when the server can't be reached, and then
   * what became of the request is unknown. */
  readonly request: (
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
  ) => Effect.Effect<Reply, EngineEnded>;
  /** Every event the server sends, from the moment it listened, each as
   * JSON; the stream ends when the server does. */
  readonly events: Stream.Stream<unknown>;
  /** How the server's process ended, once it has. */
  readonly exited: Effect.Effect<string>;
  readonly track: Effect.Effect<void>;
}

/** How a server starts: `isolated`, for generation, with none of the
 * person's MCP servers, skills or instructions; `skills`, a session's, with
 * the quarks' skills folders as a configuration layer of its own over the
 * person's (OpenCode 2's `skills` sources, read and watched as its own);
 * `untrustedFolder`, a session's that starts without its folder's setup
 * (`SessionStart.untrustedFolder`). */
export interface ServerOptions {
  readonly isolated?: true;
  readonly skills?: readonly string[];
  readonly untrustedFolder?: true;
}

/**
 * The configuration document a session's server reads inline: the person's
 * own (`inherited`), whole, with OpenCode's own timers off, as Matter's
 * schedules are the ones the person sees and stops, and the quarks' folders
 * added to its `skills`.
 * OpenCode expands `{env:…}` and `{file:…}` in the text before it reads it,
 * so a folder's braces are written as JSON escapes: the path stays data, and
 * the person's own templates expand as before. One that isn't a plain JSON
 * object (OpenCode also reads comments), or whose `skills` isn't a list, is
 * left exactly as given: undefined, and that session keeps its timers and
 * reads the quarks' skills with `matter_skill`.
 */
function inlineLayer(inherited: string | undefined, folders: readonly string[]) {
  let theirs: unknown = {};
  if (inherited !== undefined) {
    try {
      theirs = JSON.parse(inherited);
    } catch {
      return undefined;
    }
  }
  if (typeof theirs !== "object" || theirs === null || Array.isArray(theirs)) return undefined;
  // Added at the end of their text, which stays as they wrote it: the last of
  // two keys holds.
  if (!folders.length) {
    const kept = (inherited ?? "{}").trimEnd().slice(0, -1);
    return `${kept}${Object.keys(theirs).length ? "," : ""}"automations":false}`;
  }
  const own = (theirs as { skills?: unknown }).skills ?? [];
  if (!Array.isArray(own)) return undefined;
  const marks = folders.map((_, at) => `\u0000matter-skill-${at}\u0000`);
  const text = JSON.stringify({
    ...theirs,
    skills: [...own, ...marks],
    automations: false,
  });
  return marks.reduce(
    (done, mark, at) =>
      done.replace(
        JSON.stringify(mark),
        JSON.stringify(folders[at]).replace(/[{}]/g, (brace) =>
          brace === "{" ? "\\u007b" : "\\u007d",
        ),
      ),
    text,
  );
}

/** The server for a session in `folder`, for as long as the scope. */
export class OpenCodeServer extends Context.Service<
  OpenCodeServer,
  {
    readonly start: (
      folder: string,
      options?: ServerOptions,
    ) => Effect.Effect<Connection, EngineStartFailed | EngineTooOld, Scope.Scope>;
  }
>()("@matter/OpenCodeServer") {}

/** Where the server listens and the password it made, as its first two
 * lines say them, each read once its line has ended: the only lines Matter
 * reads of its output, which may arrive in any pieces. */
export function listened(output: string): { url: string; password: string } | undefined {
  const url = /^server listening on (http:\/\/127\.0\.0\.1:\d+)\r?\n/m.exec(output)?.[1];
  const password = /^server password (\S+)\r?\n/m.exec(output)?.[1];
  return url && password ? { url, password } : undefined;
}

/** The complete server-sent events in `buffer`, each frame's data joined,
 * and what is left of a frame still arriving. */
export function sseFrames(buffer: string): { frames: string[]; rest: string } {
  const parts = buffer.replaceAll("\r\n", "\n").split("\n\n");
  const rest = parts.pop() ?? "";
  const frames = parts.flatMap((frame) => {
    const data = frame
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""));
    return data.length ? [data.join("\n")] : [];
  });
  return { frames, rest };
}

// Readiness and the event stream's opening: OpenCode listens in under a
// second on this machine; a slow disk or a cold start takes a few.
const LISTEN_DEADLINE = "60 seconds";

const failedToStart = (report: string) =>
  new EngineStartFailed({ message: "OpenCode didn't start", detail: { report } });
const unreachable = (error: unknown) =>
  new EngineEnded({
    message: "OpenCode stopped answering",
    detail: { report: problemText(error) },
  });

/** OpenCode's server, started as `opencode`'s command and arguments say
 * (the binary Matter installed, and none), in the environment `env`; one
 * older than the oldest Matter runs starts nowhere (`OPENCODE_OLDEST`). */
export const serverLayer = (
  opencode: {
    readonly command: string;
    readonly args: readonly string[];
    /** The version of the program, as it said it. */
    readonly version: string;
  },
  env: NodeJS.ProcessEnv,
) =>
  Layer.effect(
    OpenCodeServer,
    Effect.gen(function* () {
      const launcher = yield* EngineLauncher;
      return OpenCodeServer.of({
        start: Effect.fn("OpenCodeServer.start")(function* (
          folder: string,
          { isolated, skills, untrustedFolder }: ServerOptions = {},
        ) {
          if (compareVersions(opencode.version, OPENCODE_OLDEST) < 0)
            return yield* new EngineTooOld({
              message: tooOldLine("opencode", opencode.version),
              guidance: updateAdvice(true),
            });
          // The server makes its password itself and prints it: one given in
          // its environment would reach every command its agent runs, which
          // could then answer the agent's own approvals.
          const { OPENCODE_PASSWORD: _given, OPENCODE_SERVER_PASSWORD: _old, ...rest } = env;
          const layer = isolated
            ? undefined
            : inlineLayer(rest.OPENCODE_CONFIG_CONTENT, skills ?? []);
          const launched = yield* launcher.launch({
            command: opencode.command,
            args: [...opencode.args, "serve", "--hostname=127.0.0.1", "--port=0"],
            cwd: folder,
            env: {
              ...Object.fromEntries(
                Object.entries(rest).filter(
                  (pair): pair is [string, string] => pair[1] !== undefined,
                ),
              ),
              // Generation must not discover the person's MCP servers, skills
              // or instructions. These are OpenCode 2's plugin-removal directives.
              ...(isolated
                ? {
                    OPENCODE_CONFIG_DIR: folder,
                    OPENCODE_CONFIG: "",
                    // This configuration literal is plain data: it stringifies.
                    // @effect-diagnostics-next-line globalJsonInEffect:off
                    OPENCODE_CONFIG_CONTENT: JSON.stringify({
                      mcp: { servers: {} },
                      plugins: [
                        "-opencode.config.mcp",
                        "-opencode.config.skill",
                        "-opencode.config.instruction",
                      ],
                      agents: {
                        build: { permissions: [{ action: "*", resource: "*", effect: "deny" }] },
                      },
                    }),
                    OPENCODE_CONFIG_PROJECT_DISABLE: "1",
                    OPENCODE_DISABLE_CLAUDE_CODE: "1",
                    OPENCODE_TEST_HOME: folder,
                  }
                : {
                    ...(layer === undefined ? {} : { OPENCODE_CONFIG_CONTENT: layer }),
                    // No configuration of the folder's or its parents': their
                    // `opencode.json`, `.opencode/` plugins, commands, agents
                    // and MCP servers, `.claude/` and `.agents/`
                    // (`packages/core/src/config/discovery.ts`, v2.3.0).
                    ...(untrustedFolder ? { OPENCODE_CONFIG_PROJECT_DISABLE: "1" } : {}),
                  }),
            },
          });
          const { url, password } = yield* listening(launched).pipe(
            Effect.timeoutOrElse({
              duration: LISTEN_DEADLINE,
              orElse: () => Effect.fail(failedToStart("it didn't listen within a minute")),
            }),
          );
          // Matter's own port for the server's life: no paired computer's carrier reaches it.
          yield* (yield* EnginePorts)(Number(new URL(url).port));
          const authorization = `Basic ${Buffer.from(`opencode:${password}`, "utf8").toString("base64")}`;
          return {
            request: (method, path, body) =>
              Effect.acquireUseRelease(
                Effect.sync(() => new AbortController()),
                (controller) =>
                  Effect.gen(function* () {
                    const json =
                      body === undefined
                        ? undefined
                        : yield* Effect.try({ try: () => requestJson(body), catch: unreachable });
                    const response = yield* Effect.tryPromise({
                      try: () =>
                        fetch(url + path, {
                          method,
                          signal: controller.signal,
                          headers: {
                            authorization,
                            ...(body === undefined ? {} : { "content-type": "application/json" }),
                          },
                          ...(body === undefined ? {} : { body: json }),
                        }),
                      catch: unreachable,
                    });
                    const text = yield* Effect.tryPromise({
                      try: () => response.text(),
                      catch: unreachable,
                    });
                    return { status: response.status, body: parsed(text) };
                  }),
                (controller) => Effect.sync(() => controller.abort()),
              ),
            events: eventsAt(url, authorization),
            exited: launched.exited.pipe(Effect.map(endedReport)),
            track: launched.track,
          } satisfies Connection;
        }),
      });
    }),
  );

/** Where the server listens, once it says so; its end before that is a failed start. */
const listening = (launched: Launched) =>
  Effect.gen(function* () {
    const found = yield* Deferred.make<{ url: string; password: string }>();
    let output: string | undefined = "";
    const read = launched.output.pipe(
      Stream.decodeText(),
      Stream.runForEach((chunk) => {
        if (output === undefined) return Effect.void;
        // Only the start's few lines are kept, and none once both are read.
        output = (output + chunk).slice(-4096);
        const server = listened(output);
        if (!server) return Effect.void;
        output = undefined;
        return Deferred.succeed(found, server);
      }),
    );
    yield* Effect.forkScoped(read);
    return yield* Effect.raceFirst(
      Deferred.await(found),
      launched.exited.pipe(Effect.flatMap((how) => Effect.fail(failedToStart(endedReport(how))))),
    );
  });

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

/** The server's events, each frame's JSON; a frame that isn't JSON ends the stream. */
const eventsAt = (url: string, authorization: string): Stream.Stream<unknown> =>
  Stream.unwrap(
    Effect.tryPromise({
      try: (signal) =>
        fetch(`${url}/api/event`, {
          signal,
          headers: { authorization, accept: "text/event-stream" },
        }),
      catch: () => undefined,
    }).pipe(
      Effect.map((response) => {
        const body = response.ok ? response.body : null;
        return body
          ? Stream.fromReadableStream({ evaluate: () => body, onError: () => undefined })
          : Stream.empty;
      }),
      Effect.orElseSucceed(() => Stream.empty),
    ),
  ).pipe(
    Stream.ignore,
    Stream.decodeText(),
    Stream.mapAccum(
      () => "",
      (buffer, chunk) => {
        const { frames, rest } = sseFrames(buffer + chunk);
        return [rest, frames] as const;
      },
    ),
    Stream.map((frame) => Option.getOrUndefined(json(frame))),
    Stream.takeWhile((event) => event !== undefined),
  );

const json = (text: string): Option.Option<unknown> => {
  try {
    return Option.some(JSON.parse(text));
  } catch {
    return Option.none();
  }
};
