import { createHash } from "node:crypto";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { JsonValue } from "../../sdk/json.ts";
import { APP_DOCUMENT_BYTES, type ServerIdentity } from "../../sdk/mcp-apps.ts";
import {
  AppDocumentTooLarge,
  type AppResource,
  AppServerChanged,
  AppServerStarting,
  AppServerStopped,
  AppServerUnknown,
  type AppTool,
  AppToolChanged,
  AppToolRefused,
  AppToolUnknown,
  AppUnavailable,
  type McpApp,
  mcpApp,
} from "./engine.ts";

/** A tool's `_meta` as MCP Apps (2026-01-26) reads it, each declaration on
 * its own: its `ui://` resource, `ui.resourceUri` or the older flat
 * `ui/resourceUri`, and who it is for, `ui.visibility`, where naming none is
 * both the model and the app. A malformed resource shows no app; a malformed
 * visibility, or a `_meta` or `ui` that isn't an object, keeps the tool from
 * apps. */
const record = Schema.Record(Schema.String, Schema.Unknown);
const resourceUri = Schema.String.check(Schema.isStartingWith("ui://"));
const visibility = Schema.Array(Schema.String);
const EVERYONE = ["model", "app"];

/** One tool of a session's MCP servers, as the engine lists it. */
interface ListedTool {
  /** The engine's own name for the tool, which its calls carry. */
  key: string;
  server: string;
  name: string;
  /** What its server calls it for people, when it says. */
  title?: string;
  meta: unknown;
  /** Whether its server marks it read-only (MCP's `readOnlyHint`). */
  readOnly: boolean;
}

/** A session's MCP servers as the engine lists them: their tools, and each
 * server's identity by its name. */
export interface Listing {
  tools: ListedTool[];
  servers: Map<string, ServerIdentity>;
}

/** A server's identity: a digest of what the engine says declares it and
 * reaches it (`declaration`), and those as the person reads them. The driver
 * picks them, never a secret such as the server's environment or headers. */
export const identityOf = (
  declaration: JsonValue,
  about: Omit<ServerIdentity, "digest">,
): ServerIdentity => ({
  digest: createHash("sha256").update(JSON.stringify(declaration)).digest("hex"),
  ...about,
});

/** How a server is reached, as the person reads it: its command's name,
 * without its path or arguments, or its web address's origin alone. */
export function reachedBy(how: { command?: string | null; url?: string | null }): string {
  if (how.url) {
    try {
      return new URL(how.url).origin;
    } catch {
      return "a web address";
    }
  }
  return how.command?.split(/[\\/]/).pop() || "a command";
}

interface Known {
  server: string;
  name: string;
  title?: string;
  app?: McpApp;
  /** Whether the server lets its app call it. */
  forApp: boolean;
  readOnly: boolean;
}

function known(tool: ListedTool, identity: ServerIdentity | undefined): Known {
  const meta =
    tool.meta == null ? {} : Option.getOrUndefined(Schema.decodeUnknownOption(record)(tool.meta));
  const ui =
    meta &&
    (meta.ui == null ? {} : Option.getOrUndefined(Schema.decodeUnknownOption(record)(meta.ui)));
  const resource = Option.getOrUndefined(
    Schema.decodeUnknownOption(resourceUri)(ui?.resourceUri ?? meta?.["ui/resourceUri"]),
  );
  const shownTo =
    ui &&
    (ui.visibility == null
      ? EVERYONE
      : Option.getOrUndefined(Schema.decodeUnknownOption(visibility)(ui.visibility)));
  // An app is bound to its server as the same reading lists it.
  const app =
    resource === undefined || identity === undefined
      ? undefined
      : mcpApp(tool.server, identity.digest, resource);
  return {
    server: tool.server,
    name: tool.name,
    ...(tool.title ? { title: tool.title } : {}),
    ...(app ? { app } : {}),
    forApp: shownTo?.includes("app") ?? false,
    readOnly: tool.readOnly,
  };
}

/** One reading of a session's MCP servers: each tool by the engine's name
 * for it, and each server's identity by its name. */
interface Reading {
  tools: Map<string, Known>;
  servers: Map<string, ServerIdentity>;
}

/** A listing as one reading: each tool by the engine's name for it, its app
 * bound to its server as the same listing lists it. */
function readingOf(listing: Listing): Reading {
  return {
    tools: new Map(
      listing.tools.map((tool) => [tool.key, known(tool, listing.servers.get(tool.server))]),
    ),
    servers: listing.servers,
  };
}

/**
 * What a session's MCP servers declare for apps, by the engine's own name for
 * each tool. To report a call's app, the latest reading serves: it is read as
 * the session starts, and again when a call names a tool it hasn't listed,
 * one reading at a time; a tool a reading still doesn't list has no app, and
 * asks for no other reading. Whatever lets an app act (its document's server,
 * a call of its tool) is checked against a reading made for it, whole, and
 * refused when that reading fails: a server replaced since never passes.
 */
export interface AppCatalogue {
  read(): Effect.Effect<boolean>;
  appOf(key: string, found: (app: McpApp) => void): McpApp | undefined;
  identity(server: string): Effect.Effect<ServerIdentity, AppUnavailable | AppServerUnknown>;
  authorize<E, R>(
    server: string,
    digest: string,
    name: string,
    allow: (tool: AppTool) => Effect.Effect<void, E, R>,
  ): Effect.Effect<
    string,
    AppUnavailable | AppServerChanged | AppToolUnknown | AppToolRefused | AppToolChanged | E,
    R
  >;
}

/** The synchronous parser sees only the last completed reading. Every read and
 * callback it starts is run in its session's scope by `fork`. Fresh authorization
 * readings share a serial lane, but never reuse a reading from before a decision. */
export function appCatalogue(
  list: () => Effect.Effect<Listing, AppUnavailable>,
  fork: (effect: Effect.Effect<void>) => void,
): AppCatalogue {
  const now = Ref.makeUnsafe<Reading>({ tools: new Map(), servers: new Map() });
  const absent = Ref.makeUnsafe(new Set<string>());
  const reading = Ref.makeUnsafe<Deferred.Deferred<boolean> | undefined>(undefined);
  const lane = Semaphore.makeUnsafe(1);
  const fresh = Effect.fn("McpApps.fresh")(function* () {
    return yield* lane.withPermit(
      Effect.gen(function* () {
        const listing = yield* Effect.suspend(list);
        const next = readingOf(listing);
        yield* Ref.set(now, next);
        return next;
      }),
    );
  });
  const read = Effect.fn("McpApps.read")(function* () {
    const own = yield* Deferred.make<boolean>();
    const selected = yield* Ref.modify(reading, (active) => [active ?? own, active ?? own]);
    if (selected !== own) return yield* Deferred.await(selected);
    return yield* fresh().pipe(
      Effect.as(true),
      Effect.catchTag("APP_UNAVAILABLE", (error) =>
        Effect.logWarning("MCP servers' tools", error).pipe(Effect.as(false)),
      ),
      Effect.tap((value) => Deferred.succeed(own, value)),
      Effect.onInterrupt(() => Deferred.succeed(own, false)),
      Effect.ensuring(Ref.set(reading, undefined)),
    );
  });
  const callable = Effect.fn("McpApps.callable")(function* (
    server: string,
    digest: string,
    name: string,
  ) {
    const reading = yield* fresh();
    if (reading.servers.get(server)?.digest !== digest)
      return yield* new AppServerChanged({
        message: `${server} is another server than the app's.`,
        guidance:
          "Open the app again: the person decides whether this server's apps may call its tools.",
      });
    const [key, tool] =
      [...reading.tools].find(([, each]) => each.server === server && each.name === name) ?? [];
    if (key === undefined || !tool)
      return yield* new AppToolUnknown({ message: `${server} has no tool ${name}.` });
    if (!tool.forApp)
      return yield* new AppToolRefused({ message: `${server} keeps ${name} from its apps.` });
    return {
      key,
      tool: {
        name: tool.name,
        ...(tool.title ? { title: tool.title } : {}),
        readOnly: tool.readOnly,
      },
    };
  });
  return {
    read,
    appOf: (key, found) => {
      // The engine parsers call appOf synchronously while reading native messages;
      // they can only read the last completed catalogue here.
      const tool = Ref.getUnsafe(now).tools.get(key);
      if (tool) return tool.app;
      if (!Ref.getUnsafe(absent).has(key))
        fork(
          read().pipe(
            Effect.andThen(
              Effect.gen(function* () {
                const listed = (yield* Ref.get(now)).tools.get(key);
                if (listed?.app) found(listed.app);
                else if (!listed) yield* Ref.update(absent, (keys) => new Set([...keys, key]));
              }),
            ),
          ),
        );
      return undefined;
    },
    identity: Effect.fn("McpApps.identity")(function* (server) {
      const identity = (yield* fresh()).servers.get(server);
      if (identity === undefined)
        return yield* new AppServerUnknown({ message: `The engine has no server ${server} here.` });
      return identity;
    }),
    // `allow` can wait on the person. The second whole reading guards precisely
    // the server and tool they saw, preserving allow's own failure unchanged.
    authorize: Effect.fn("McpApps.authorize")(function* <E, R>(
      server: string,
      digest: string,
      name: string,
      allow: (tool: AppTool) => Effect.Effect<void, E, R>,
    ) {
      const seen = yield* callable(server, digest, name);
      yield* allow(seen.tool);
      const now = yield* callable(server, digest, name);
      if (now.tool.readOnly !== seen.tool.readOnly)
        return yield* new AppToolChanged({
          message: `${server}'s ${name} changed since it was allowed.`,
          guidance: "Try again: it is asked about as it is now.",
        });
      return now.key;
    }),
  };
}

/** How long an app waits for its server to start before saying so, and,
 * where the engine can't say when a server started, the first and longest
 * pause between looks. */
const SERVER_START = { limitMs: 30_000, firstMs: 250, longestMs: 4_000 };

/** A server as the engine says it is now: started, still starting, or
 * stopped for a reason in the engine's words. */
export type ServerState = "started" | "starting" | { stopped: string };

/**
 * Waits while `state` says `server` is still starting, so an app whose engine
 * just connected opens once its server has. `starts`, where the engine says
 * when a server's state changes, wakes it; otherwise it looks again after a
 * pause that doubles, jittered, up to the longest. Refused, coded, once
 * `timing.limitMs` passed, or when the server stopped.
 */
export const untilStarted = Effect.fn("McpApps.untilStarted")(function* <E, R>(
  server: string,
  state: () => Effect.Effect<ServerState, E, R>,
  starts?: (changed: () => void) => () => void,
  timing = SERVER_START,
) {
  const changes = yield* Queue.sliding<void>(1);
  const deadline = (yield* Clock.currentTimeMillis) + timing.limitMs;
  let pause = timing.firstMs;
  let changed = false;
  const unsubscribe = starts?.(() => {
    changed = true;
    Queue.offerUnsafe(changes, undefined);
  });
  return yield* Effect.gen(function* () {
    for (;;) {
      changed = false;
      yield* Queue.clear(changes);
      const now = yield* state();
      if (now === "started") return;
      if (now !== "starting")
        return yield* new AppServerStopped({
          message: `${server} isn't running`,
          detail: { report: now.stopped },
        });
      const left = deadline - (yield* Clock.currentTimeMillis);
      if (left <= 0)
        return yield* new AppServerStarting({
          message: `${server} is still starting.`,
          guidance: "Try again in a moment.",
        });
      if (changed) continue;
      const jitter = yield* Random.next;
      const wait = starts ? left : Math.min(left, Math.ceil(pause * (0.5 + jitter)));
      pause = Math.min(pause * 2, timing.longestMs);
      yield* starts ? Queue.take(changes).pipe(Effect.timeoutOption(wait)) : Effect.sleep(wait);
    }
  }).pipe(Effect.ensuring(Effect.sync(() => unsubscribe?.())));
});

/** An app's server that gave no answer Matter could use, as Matter says it. */
export const unanswered = (cause: unknown) =>
  new AppUnavailable({
    message: "The app's server didn't answer",
    guidance: "Try again once the conversation's engine runs.",
    cause,
  });

/** What the engine said when it couldn't read an app's document or call its
 * tool, as Matter says it; a coded failure stays as it was. */
export function appUnavailable(
  error: unknown,
): AppUnavailable | AppDocumentTooLarge | AppServerStarting | AppServerStopped {
  if (
    error instanceof AppUnavailable ||
    error instanceof AppDocumentTooLarge ||
    error instanceof AppServerStarting ||
    error instanceof AppServerStopped
  )
    return error;
  return unanswered(error);
}

/** A `resources/read` answer's first content, as an app's document: its text,
 * or its blob read as UTF-8. */
const content = Schema.Struct({
  uri: Schema.String,
  mimeType: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  blob: Schema.optional(Schema.String),
  _meta: Schema.optional(Schema.Json),
});
export function appDocument(answer: unknown, uri: string): AppResource {
  const parsed = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.Struct({ contents: Schema.Array(content) }))(answer),
  );
  const [first] = parsed ? parsed.contents : [];
  // Measured before it is decoded or copied.
  if (
    (first?.text !== undefined && Buffer.byteLength(first.text) > APP_DOCUMENT_BYTES) ||
    (first?.blob !== undefined && Buffer.byteLength(first.blob, "base64") > APP_DOCUMENT_BYTES)
  )
    throw new AppDocumentTooLarge({
      message: `The app's document is over ${APP_DOCUMENT_BYTES / 1024 / 1024} MB.`,
      guidance: "Its server's own author can make it smaller.",
    });
  const text =
    first?.text ?? (first?.blob ? Buffer.from(first.blob, "base64").toString() : undefined);
  if (!first || text === undefined)
    throw new AppUnavailable({
      message: "The app's server gave no page to show",
      detail: { report: `No document at ${uri}` },
    });
  return {
    uri: first.uri,
    ...(first.mimeType ? { mimeType: first.mimeType } : {}),
    text,
    ...(first._meta === undefined ? {} : { meta: first._meta }),
  };
}

/** An MCP tool's result as an app reads it, from what the engine answered. */
export const toolResult = Schema.StructWithRest(
  Schema.Struct({
    content: Schema.Array(Schema.Json),
    structuredContent: Schema.optional(Schema.Json),
    isError: Schema.optional(Schema.Boolean),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
