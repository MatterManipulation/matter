import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AppServers } from "../src/home/app-servers.ts";
import { STRICT } from "../src/home/file.ts";
import { serverIdentitySchema } from "../src/sdk/mcp-apps-schema.ts";
import { onHome } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

const weather = {
  engine: "codex" as const,
  server: "weather",
  identity: { digest: "a".repeat(64), declared: "config.toml", reached: "weather.example" },
};

it.effect(
  "an app-servers file Matter can't read doesn't stop it: no app acts without asking, and none is saved over it",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("app-servers-unreadable"));
      const file = join(home, "app-servers.json");
      yield* Effect.promise(() => writeFile(file, '{ "allowed": [ '));
      yield* Effect.gen(function* () {
        const servers = yield* AppServers;
        expect(yield* servers.allows(weather)).toBe(false);
        expect(yield* Effect.flip(servers.allow(weather, yield* servers.revision))).toMatchObject({
          code: "APP_SERVERS_UNREADABLE",
        });
        expect(yield* servers.allows(weather)).toBe(false);
      }).pipe(Effect.provide(onHome(home, AppServers.layer)));
      expect(yield* Effect.promise(() => readFile(file, "utf8"))).toBe('{ "allowed": [ ');
    }),
);

it("an app identity rejects extra fields and malformed digests and counts code points", () => {
  const decode = Schema.decodeUnknownSync(serverIdentitySchema, STRICT);
  expect(decode({ ...weather.identity, declared: "🌍".repeat(512) }).declared).toHaveLength(1024);
  for (const value of [
    { ...weather.identity, extra: true },
    { ...weather.identity, digest: "A".repeat(64) },
    { ...weather.identity, declared: "🌍".repeat(513) },
  ])
    expect(() => decode(value)).toThrow();
});
