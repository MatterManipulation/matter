import { chmod, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { inspect } from "node:util";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { afterEach, describe, test, vi } from "vitest";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import type { InstalledQuark } from "../src/home/registry.ts";
import { QuarkSecrets } from "../src/home/secrets.ts";
import { homeServicesOn } from "../src/home/services.ts";
import { SecretRequests } from "../src/quark-host/ports.ts";
import { processSecrets } from "../src/quark-host/process-secrets.ts";
import { secretRequest } from "../src/quark-host/secret-broker.ts";
import { holdRename, renames } from "./held-rename.ts";
import { onHome } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

const setup = Effect.gen(function* () {
  const home = yield* Effect.promise(() => tempFolder("secrets"));
  const context = yield* Layer.build(onHome(home, QuarkSecrets.layer));
  return { home, store: yield* Effect.provide(QuarkSecrets, context) };
});
/** Where the store keeps `board`'s one secret. */
const secretFile = async (home: string) => {
  const folder = join(home, "secrets", "board");
  const [name] = await readdir(folder);
  return join(folder, name ?? "");
};
/** Windows has no modes; the person's profile keeps others out there. */
const modes = process.platform !== "win32";

vi.mock("node:fs/promises", async (original) =>
  (await import("./held-rename.ts")).renaming(await original()),
);
afterEach(() => {
  renames.before = undefined;
  renames.removing = undefined;
});

/** A whole turn of the event loop, in which every fiber that can run does. */
const turn = Effect.promise(() => new Promise<void>((done) => setImmediate(done)));

describe("quark secret store", () => {
  it.effect(
    "keeps a value's own bytes in a file only the person can read, named so it tells no key",
    () =>
      Effect.gen(function* () {
        const { home, store } = yield* setup;

        yield* store.set("board", "postgres:staging:main", "correct horse battery staple");

        expect(yield* store.get("board", "postgres:staging:main")).toBe(
          "correct horse battery staple",
        );
        // Beside the quark's data, not in it.
        const directory = join(home, "secrets", "board");
        const files = yield* Effect.promise(() => readdir(directory));
        expect(files).toHaveLength(1);
        expect(files[0]).toMatch(/^[a-f0-9]{64}\.secret$/);
        expect(files[0]).not.toContain("postgres");
        expect(yield* Effect.promise(() => readFile(join(directory, files[0] ?? ""), "utf8"))).toBe(
          "correct horse battery staple",
        );
        if (modes) {
          expect((yield* Effect.promise(() => stat(directory))).mode & 0o777).toBe(0o700);
          expect(
            (yield* Effect.promise(() => stat(join(directory, files[0] ?? "")))).mode & 0o777,
          ).toBe(0o600);
        }

        yield* store.delete("board", "postgres:staging:main");
        expect(yield* store.get("board", "postgres:staging:main")).toBeNull();
      }),
  );

  it.effect("deletes the secrets of a quark no longer installed, and leaves its data", () =>
    Effect.gen(function* () {
      const { home, store } = yield* setup;
      yield* store.set("board", "vault:token", "kept");
      yield* store.set("aws", "session", "gone");
      yield* Effect.promise(() => mkdir(join(home, "quarks", "aws"), { recursive: true }));
      yield* Effect.promise(() => writeFile(join(home, "quarks", "aws", "notes.md"), "mine"));
      yield* store.collect((id) => id === "board");
      expect(yield* store.get("board", "vault:token")).toBe("kept");
      expect(yield* Effect.flip(store.get("aws", "session"))).toMatchObject({
        code: "SECRET_INSTALLATION_REMOVED",
      });
      expect(
        yield* Effect.promise(() => readFile(join(home, "quarks", "aws", "notes.md"), "utf8")),
      ).toBe("mine");
    }),
  );

  it.effect("rejects malformed quark scopes, keys, and oversized or empty values", () =>
    Effect.gen(function* () {
      const { store } = yield* setup;
      const oversized = "x".repeat(65_537);

      for (const operation of [
        () => store.get("../board", "valid").pipe(Effect.asVoid),
        () => store.get("board", "../escape").pipe(Effect.asVoid),
        () => store.get("board", "x".repeat(129)).pipe(Effect.asVoid),
        () => store.set("board", "valid", ""),
        () => store.set("board", "valid", oversized),
      ]) {
        expect(yield* Effect.flip(operation())).toMatchObject({ code: "SECRET_INVALID_REQUEST" });
      }
    }),
  );

  it.effect("reads a secret saved before main's graph was built again on the same home", () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("secrets-again"));
      // Main's own graph of the home, as each start of Matter builds it.
      const graph = Effect.gen(function* () {
        const context = yield* Layer.build(
          homeServicesOn(HomeFiles.layer).pipe(Layer.provide(Home.layerTest(home))),
        );
        return yield* Effect.provide(QuarkSecrets, context);
      });
      yield* Effect.scoped(
        Effect.flatMap(graph, (store) => store.set("board", "database", "secret")),
      );
      const again = yield* graph;
      expect(yield* again.get("board", "database")).toBe("secret");
    }),
  );

  it.effect.skipIf(!modes || process.getuid?.() === 0)(
    "refuses in one failure, writing nothing, where its directory can't be written",
    () =>
      Effect.gen(function* () {
        const { home, store } = yield* setup;
        const directory = join(home, "secrets", "board");
        yield* Effect.promise(() => mkdir(join(home, "secrets"), { mode: 0o700 }));
        yield* Effect.promise(() => mkdir(directory, { mode: 0o500 }));
        expect(yield* Effect.flip(store.set("board", "database", "secret"))).toMatchObject({
          code: "SECRET_STORE_FAILED",
          message: "Secret storage request failed",
        });
        yield* Effect.promise(() => chmod(directory, 0o700));
        expect(yield* Effect.promise(() => readdir(directory))).toEqual([]);
        expect(yield* store.get("board", "database")).toBeNull();
      }),
  );

  it.effect(
    "refuses a value an earlier Matter sealed in the plain failure, telling none of its bytes, and leaves it",
    () =>
      Effect.gen(function* () {
        const { home, store } = yield* setup;
        yield* store.set("board", "database", "secret");
        const path = yield* Effect.promise(() => secretFile(home));
        // As safeStorage sealed one: its tag, then bytes that are no text.
        const sealed = Buffer.concat([Buffer.from("v11"), Buffer.from([0xc3, 0x28, 0xa0, 0xff])]);
        yield* Effect.promise(() => writeFile(path, sealed));
        const failure = yield* Effect.flip(store.get("board", "database"));
        expect(failure).toMatchObject({ code: "SECRET_STORE_FAILED" });
        const said = [JSON.stringify(failure), String(failure), inspect(failure, { depth: 10 })];
        for (const form of [sealed.toString("hex"), sealed.toString("base64"), "v11"])
          expect(said.join("\n")).not.toContain(form);
        expect(yield* Effect.promise(() => readFile(path))).toEqual(sealed);
        // Set again, it reads.
        yield* store.set("board", "database", "again");
        expect(yield* store.get("board", "database")).toBe("again");
      }),
  );

  it.effect("writes nothing of a write given up while it waits for the one before it", () =>
    Effect.gen(function* () {
      const { store } = yield* setup;
      const rename = holdRename((to) => to.endsWith(".secret"));
      const first = yield* Effect.forkScoped(store.set("board", "database", "first"));
      yield* Effect.promise(() => rename.entered);
      // Begun now, so it waits in the secret's lane when it is given up.
      const second = yield* Effect.forkScoped(store.set("board", "database", "second"), {
        startImmediately: true,
      });
      const givenUp = yield* Effect.forkScoped(Fiber.interrupt(second));
      rename.release();
      yield* Fiber.join(first);
      yield* Fiber.join(givenUp);
      expect(yield* store.get("board", "database")).toBe("first");
    }),
  );

  it.effect(
    "keeps the earlier value, and no staged copy, when the replacement's rename fails",
    () =>
      Effect.gen(function* () {
        const { home, store } = yield* setup;
        yield* store.set("board", "database", "first");
        renames.before = async (to) => {
          if (to.endsWith(".secret")) throw new Error("injected rename failure");
        };
        expect((yield* Effect.flip(store.set("board", "database", "second"))).code).toBe(
          "SECRET_STORE_FAILED",
        );
        renames.before = undefined;
        expect(yield* store.get("board", "database")).toBe("first");
        expect(yield* Effect.promise(() => readdir(join(home, "secrets", "board")))).toHaveLength(
          1,
        );
      }),
  );

  it.effect.each(["replace", "delete"])(
    "a write whose rename is with the system finishes though it is given up, and a %s asked after it waits for it",
    (nextAction) =>
      Effect.gen(function* () {
        const { store } = yield* setup;
        const rename = holdRename((to) => to.endsWith(".secret"));
        // As a quark's process that has gone asked it.
        const earlier = yield* Effect.forkScoped(store.set("board", "database", "retired-value"));
        yield* Effect.promise(() => rename.entered);
        const givenUp = yield* Effect.forkScoped(Fiber.interrupt(earlier));
        const next = yield* Effect.forkScoped(
          nextAction === "replace"
            ? store.set("board", "database", "current-value")
            : store.delete("board", "database"),
        );
        // Every fiber has had its turns: giving up reached the write, if it could.
        yield* turn;
        yield* turn;
        expect(givenUp.pollUnsafe()).toBeUndefined();
        expect(next.pollUnsafe()).toBeUndefined();
        // Still the store's to finish: its copy isn't cleaned up under the rename.
        expect(rename.cleanedUnder()).toBe(false);
        rename.release();
        yield* Fiber.join(givenUp);
        yield* Fiber.join(next);
        expect(yield* store.get("board", "database")).toBe(
          nextAction === "replace" ? "current-value" : null,
        );
      }),
  );
});

test("secret boundary rejects unknown fields and counts UTF-8 bytes", () => {
  for (const value of [
    { action: "get", key: "key" },
    { action: "delete", key: "key" },
    { action: "set", key: "key", value: "🌍".repeat(16384) },
  ])
    expect(
      Result.isSuccess(
        Schema.decodeUnknownResult(secretRequest, { onExcessProperty: "error" })(value),
      ),
    ).toBe(true);
  for (const value of [
    { action: "get", key: "key", value: "secret" },
    { action: "set", key: "key", value: "" },
    { action: "set", key: "key", value: "🌍".repeat(16385) },
    { action: "get", key: "../key" },
    { action: "get", key: "key", installation: "other" },
  ])
    expect(
      Result.isSuccess(
        Schema.decodeUnknownResult(secretRequest, { onExcessProperty: "error" })(value),
      ),
    ).toBe(false);
});

it.effect(
  "a quark asking for a secret it doesn't declare is refused before the store, honoring exact and prefix-family keys",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const asked: string[] = [];
        const quark = {
          manifest: {
            secrets: [
              { key: "token", title: "Token", description: "API token" },
              { prefix: "postgres:", title: "Postgres", description: "Database password" },
            ],
          },
        } as unknown as InstalledQuark;
        const { receive } = yield* processSecrets(
          quark,
          { id: "fixture", installation: "inst", revision: "1" },
          () => false,
        ).pipe(
          Effect.provide(
            Layer.succeed(SecretRequests, {
              request: (_identity, req) =>
                Effect.sync(() => {
                  asked.push(req.key);
                  return req.action === "get" ? null : undefined;
                }),
              hear: () => Effect.void,
            }),
          ),
        );
        expect(yield* receive({ action: "get", key: "token" })).toEqual({ value: null });
        expect(yield* receive({ action: "get", key: "postgres:main" })).toEqual({ value: null });
        for (const req of [
          { action: "set" as const, key: "undeclared", value: "v" },
          { action: "get" as const, key: "undeclared" },
          { action: "get" as const, key: "main:postgres:" },
        ])
          expect(yield* Effect.flip(receive(req))).toMatchObject({ code: "SECRET_UNDECLARED" });
        expect(asked).toEqual(["token", "postgres:main"]);
      }),
    ),
);
