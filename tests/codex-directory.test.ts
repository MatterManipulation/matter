// The kept Codex directory: whose it is, what it holds and how often Codex is asked.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import type { ConnectorList } from "../src/contract/integrations.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { codexDirectory } from "../src/server/codex-directory.ts";

const inHome = <A, E>(
  work: (home: string, file: string) => Effect.Effect<A, E, HomeFiles>,
): Effect.Effect<A, E> =>
  Effect.acquireUseRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), "matter-codex-directory-"))),
    (home) =>
      work(home, join(home, "cache", "codex-directory.json")).pipe(
        Effect.provide(HomeFiles.layer.pipe(Layer.provide(Home.layerTest(home)))),
      ),
    (home) => Effect.sync(() => rmSync(home, { recursive: true, force: true })),
  );
const listed = (account: string, ...ids: string[]): ConnectorList => ({
  account,
  accountEmail: "person@example.com",
  items: ids.map((id) => ({
    id,
    name: id,
    state: "available",
    icon: `https://files.openai.com/content?id=${id}&sig=secret`,
  })),
});
const signedIn = (account: string): ConnectorList => ({ ...listed(account), items: [] });

it.effect("windows share one read, and the next start shows it until it is a day old", () =>
  inHome((home, file) =>
    Effect.gen(function* () {
      const answer = yield* Deferred.make<ConnectorList>();
      let reads = 0;
      const read = Effect.suspend(() => {
        reads += 1;
        return Deferred.await(answer);
      });
      yield* Effect.scoped(
        Effect.gen(function* () {
          const directory = yield* codexDirectory(home, read);
          yield* directory.seen(signedIn("work"));
          const closed = yield* Effect.forkScoped(directory.list(false));
          const open = yield* Effect.forkScoped(directory.list(true));
          yield* TestClock.adjust("1 second");
          yield* Fiber.interrupt(closed);
          yield* Deferred.succeed(answer, listed("work", "asana"));
          expect((yield* Fiber.join(open)).items).toHaveLength(1);
        }),
      );
      expect(readFileSync(file, "utf8")).not.toContain("secret");
      yield* Effect.scoped(
        Effect.gen(function* () {
          const directory = yield* codexDirectory(home, read);
          yield* directory.seen(signedIn("work"));
          const kept = yield* directory.list(false);
          expect(kept.items).toEqual([{ id: "asana", name: "asana", state: "available" }]);
          expect(kept.stale).toBeUndefined();
          yield* TestClock.adjust("25 hours");
          expect((yield* directory.list(false)).stale).toBe(true);
        }),
      );
      expect(reads).toBe(1);
    }),
  ),
);

it.effect("another workspace or a sign-out leaves nothing of the last one, even a late read", () =>
  inHome((home, file) =>
    Effect.scoped(
      Effect.gen(function* () {
        const late = yield* Deferred.make<ConnectorList>();
        const answers = [
          Effect.succeed(listed("work", "payroll")),
          Deferred.await(late),
          Effect.succeed(listed("home", "recipes")),
        ];
        const directory = yield* codexDirectory(
          home,
          Effect.suspend(() => answers.shift() ?? Effect.die(new Error("Asked too often"))),
        );
        yield* directory.seen(signedIn("work"));
        yield* directory.list(false);
        expect(readFileSync(file, "utf8")).toContain("payroll");
        const old = yield* Effect.forkScoped(directory.list(true));
        yield* TestClock.adjust("1 second");
        yield* directory.seen(signedIn("home"));
        expect(existsSync(file)).toBe(false);
        yield* Deferred.succeed(late, listed("work", "payroll"));
        yield* Fiber.join(old);
        expect(existsSync(file)).toBe(false);
        expect((yield* directory.list(false)).items.map(({ id }) => id)).toEqual(["recipes"]);
        yield* directory.seen({ signedOut: true, items: [] });
        expect(existsSync(file)).toBe(false);
      }),
    ),
  ),
);
