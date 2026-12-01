import * as Schema from "effect/Schema";
import { expect, test } from "vitest";
import { mcpServersConfig } from "../src/agent/drivers/codex-schemas.ts";
import { codexServerIdentity } from "../src/agent/drivers/codex-server-identity.ts";

test("a server's identity is the layer of Codex's configuration that declares it, and how it is reached, never its secrets", () => {
  const setup = (layer: object, server: object) =>
    Schema.decodeUnknownSync(mcpServersConfig)({
      config: { mcp_servers: { weather: server } },
      origins: { "mcp_servers.weather.command": { name: layer } },
    });
  const project = { type: "project", dotCodexFolder: "/work/.codex" };
  const served = { command: "/opt/bin/weather", args: ["--key=k"], env: { KEY: "a" } };
  const digest = (server: { name: string; pluginId?: string }, layer: object, how: object) =>
    codexServerIdentity(server, setup(layer, how), "/work").digest;
  const identity = codexServerIdentity({ name: "weather" }, setup(project, served), "/work");
  // The person reads where and how, never its arguments.
  expect(identity).toEqual({
    digest: expect.stringMatching(/^[0-9a-f]{64}$/),
    declared: "/work/.codex",
    reached: "weather",
  });
  expect(digest({ name: "weather" }, project, { ...served, env: { KEY: "b" } })).toBe(
    identity.digest,
  );
  const user = { type: "user", file: "/u/config.toml" };
  expect(codexServerIdentity({ name: "weather" }, setup(user, served), "/work").declared).toBe(
    "your config.toml",
  );
  expect(digest({ name: "weather" }, user, served)).not.toBe(identity.digest);
  expect(digest({ name: "weather" }, project, { ...served, args: ["other"] })).not.toBe(
    identity.digest,
  );
  expect(digest({ name: "weather", pluginId: "weather@market" }, project, served)).not.toBe(
    identity.digest,
  );
});

test("a command the person's own config declares is another server in another folder, unless it names where it runs", () => {
  const user = { type: "user", file: "/u/config.toml" };
  const setup = (server: object) =>
    Schema.decodeUnknownSync(mcpServersConfig)({
      config: { mcp_servers: { local: server } },
      origins: { "mcp_servers.local.command": { name: user } },
    });
  const local = { command: "./server", args: ["--port", "0"] };
  const digest = (server: object, folder: string) =>
    codexServerIdentity({ name: "local" }, setup(server), folder).digest;
  expect(digest(local, "/work/a")).not.toBe(digest(local, "/work/b"));
  const placed = { ...local, cwd: "/srv/local" };
  expect(digest(placed, "/work/a")).toBe(digest(placed, "/work/b"));
});
