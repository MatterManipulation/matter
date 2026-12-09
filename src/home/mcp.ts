import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { matterFailure } from "../sdk/coded-error.ts";
import { missingFile, syncFolder, writeWhole } from "../sdk/files.ts";
import { fileFailure, readStored, writeStored } from "./file.ts";
import type { HomeFiles } from "./home-files.ts";

const FILE = "mcp.json";
const TOKEN_FILE = "mcp-token";

const formatSchema = Schema.Struct({
  url: Schema.String.check(Schema.makeFilter((url) => URL.canParse(url))),
});
class McpConfigUnreadable extends matterFailure<McpConfigUnreadable>()("MCP_CONFIG_UNREADABLE", {
  message: "Matter's saved agent connection isn't a local Matter address.",
  guidance: "Ask your agent to repair the saved connection with Matter closed.",
  agentGuidance: `Fix mcp.json with Matter stopped, then restart Matter.\nThe recorded endpoint isn't a local Matter address.`,
}) {}

export interface Endpoint {
  url: string;
}

const readEndpoint = Effect.fn(function* (home: string, files?: HomeFiles["Service"]) {
  const format = yield* files
    ? files.read(FILE, formatSchema)
    : readStored(join(home, FILE), formatSchema);
  if (!format) return undefined;
  const url = new URL(format.url);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    url.pathname !== "/mcp" ||
    !url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return yield* new McpConfigUnreadable();
  return { url: format.url };
});
export const endpointPort = Effect.fn("endpointPort")(function* (
  home: string,
  files?: HomeFiles["Service"],
) {
  const endpoint = yield* readEndpoint(home, files);
  return endpoint ? Number(new URL(endpoint.url).port) : 0;
});

export const endpointCredentials = Effect.fn("endpointCredentials")(function* (home: string) {
  const endpoint = yield* readEndpoint(home);
  if (!endpoint) return undefined;
  const tokenPath = join(home, TOKEN_FILE);
  const token = yield* readToken(tokenPath).pipe(
    Effect.mapError((error) =>
      fileFailure(tokenPath, error instanceof MissingToken ? error.cause : error),
    ),
  );
  return { url: endpoint.url, token };
});
class MissingToken extends Data.TaggedError("MissingToken")<{ cause: unknown }> {}
const readToken = Effect.fn(function* (path: string) {
  const text = yield* Effect.tryPromise({
    try: () => readFile(path, "utf8"),
    catch: (error) =>
      missingFile(error) ? new MissingToken({ cause: error }) : fileFailure(path, error),
  });
  const token = text.trim();
  if (!/^[a-f0-9]{64}$/.test(token))
    return yield* fileFailure(path, new Error("Invalid endpoint token"));
  return token;
});
export const saveEndpoint = (home: string, value: Endpoint, files?: HomeFiles["Service"]) =>
  files
    ? files.write(FILE, formatSchema, { url: value.url })
    : writeStored(join(home, FILE), formatSchema, { url: value.url });

/** The endpoint token is opaque text, never a live configuration object. */
const tokenWrites = Semaphore.makeUnsafe(1);
export const endpointToken = (home: string) =>
  tokenWrites.withPermits(1)(loadOrCreateToken(home)).pipe(Effect.uninterruptible);
const loadOrCreateToken = Effect.fn(function* (home: string) {
  const tokenPath = join(home, TOKEN_FILE);
  return yield* readToken(tokenPath).pipe(
    Effect.mapError((error) =>
      error instanceof MissingToken ? error : fileFailure(tokenPath, error),
    ),
    Effect.catchTag("MissingToken", () =>
      Effect.gen(function* () {
        const token = randomBytes(32).toString("hex");
        yield* writeWhole(tokenPath, token, { mode: 0o600, over: null, sync: true }).pipe(
          Effect.andThen(syncFolder(dirname(resolve(tokenPath)))),
          Effect.catchTag("FileError", ({ cause }) => Effect.die(cause)),
        );
        return token;
      }),
    ),
  );
});
