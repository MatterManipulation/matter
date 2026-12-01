import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { NotificationAnswers } from "../src/home/notifications.ts";
import { Permissions } from "../src/home/permissions.ts";
import type { InstalledQuark } from "../src/home/registry.ts";
import { QuarkSecrets } from "../src/home/secrets.ts";
import { Agent } from "../src/server/agent.ts";
import { AgentSecrets } from "../src/server/agent-secrets.ts";
import { collectStores } from "../src/server/collect-stores.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { QuarkNotices } from "../src/server/quark-notifications.ts";
import { Scheduler } from "../src/server/scheduler.ts";
import { onHome } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

/** The stores a removed quark leaves, over a home of the test's own, the
 * person's cards over a window whose page has loaded, and stand-ins for the
 * owners whose own tests cover what they collect, which say they were asked. */
const stores = (home: string, asked: string[]) =>
  Layer.mergeAll(
    onHome(home, Layer.mergeAll(QuarkSecrets.layer, Permissions.layer, NotificationAnswers.layer)),
    Confirmations.layer,
    Layer.succeed(AgentSecrets, {
      changed: () => Effect.sync(() => void asked.push("agent secrets")),
    } as unknown as AgentSecrets["Service"]),
    Layer.succeed(Agent, {
      quarksInstalled: () => Effect.sync(() => void asked.push("agents")),
    } as unknown as Agent["Service"]),
    Layer.succeed(Scheduler, {
      collect: Effect.sync(() => void asked.push("schedules")),
    } as unknown as Scheduler["Service"]),
    Layer.succeed(QuarkNotices, {
      collect: () => Effect.sync(() => void asked.push("notifications")),
    } as unknown as QuarkNotices["Service"]),
  );
const gone = { id: "gone", installation: "gone", title: "Gone" };

it.effect(
  "a removed quark's stores go only once none of its processes runs: while one does, nothing is collected",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("collect-stores"));
      const asked: string[] = [];
      yield* Effect.gen(function* () {
        const secrets = yield* QuarkSecrets;
        const answers = yield* NotificationAnswers;
        yield* secrets.set("gone", "token", "made-up");
        yield* answers.set("gone", true);
        const confirmations = yield* Confirmations;
        const card = yield* Effect.forkChild(
          confirmations.ask({ title: "Deploy?", rows: [], confirmLabel: "Deploy" }, gone),
        );
        yield* Effect.yieldNow;
        // Removed, but a process of its own still runs.
        const refused = yield* Effect.flip(collectStores([], ["gone"]));
        expect(refused).toMatchObject({ code: "INSTALLATION_CLEANUP_FAILED" });
        expect(asked).toEqual([]);
        expect(yield* confirmations.snapshot).toHaveLength(1);
        expect(yield* secrets.get("gone", "token")).toBe("made-up");
        expect((yield* answers.current).gone).toBe(true);
        // None runs now: every store lets it go.
        yield* collectStores([] as readonly InstalledQuark[], []);
        expect(asked).toEqual(["agent secrets", "agents", "schedules", "notifications"]);
        // Its card closed unanswered.
        expect(yield* Fiber.join(card)).toEqual({ decision: "timeout" });
        expect(yield* Effect.flip(secrets.get("gone", "token"))).toMatchObject({
          code: "SECRET_INSTALLATION_REMOVED",
        });
      }).pipe(Effect.provide(stores(home, asked)));
    }),
);
