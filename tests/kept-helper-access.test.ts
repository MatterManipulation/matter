import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { SessionView } from "../src/agent/view.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { QuarkSecrets } from "../src/home/secrets.ts";
import { type Caller, MATTER_AGENT } from "../src/quark-host/callers.ts";
import { EndpointAccess } from "../src/quark-host/endpoint-access.ts";
import { OwnAgents } from "../src/quark-host/ports.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import type { AgentAccess } from "../src/sdk/agents.ts";
import type { HelperConversation } from "../src/sdk/conversations.ts";
import { makeKept } from "../src/server/agent/kept.ts";
import { Agent } from "../src/server/agent.ts";
import { QuietTurns } from "../src/server/attention.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { WebDesk } from "../src/server/desks.ts";
import { ForksInProgress } from "../src/server/forks-in-progress.ts";
import { hostPortsLayer } from "../src/server/host-ports.ts";
import { MainNews } from "../src/server/main-news.ts";
import { Palettes } from "../src/server/palette.ts";
import { QuarkNotices } from "../src/server/quark-notifications.ts";
import { Scheduler } from "../src/server/scheduler.ts";
import { WebRoutes } from "../src/server/web-routes.ts";
import { Windows } from "../src/server/window-handlers.ts";

const DEVICE = "6f0c1a52-1111-4c2b-9a3e-1d2c3b4a5f60";
const TREE = "a".repeat(32);
const HELPER = "b".repeat(32);

const linkedHelper: HelperConversation = {
  kind: "helper",
  parent: { kind: "computer", device: DEVICE, tree: TREE },
  helper: HELPER,
};

const localHelper: HelperConversation = {
  kind: "helper",
  parent: { kind: "matter" },
  helper: "c".repeat(32),
};

const viewIn = (
  engine: SessionView["engine"],
  mode: string,
  choice?: NonNullable<SessionView["mode"]>["choice"],
  connection: SessionView["connection"] = { state: "ready" },
): SessionView =>
  ({
    engine,
    connection,
    mode: { current: mode, values: [], ...(choice ? { choice } : {}) },
    approvals: [{ id: "a1", tool: "act", askedAt: 1 }],
    questions: [],
  }) as unknown as SessionView;

it.effect(
  "kept tracks computer-tree helper access without duplicating asks into waiting, and clears on close or process end",
  () =>
    Effect.gen(function* () {
      const kept = yield* makeKept();
      expect(yield* kept.helperAccessOf(linkedHelper)).toBeUndefined();

      // Codex full access maps to "own" and reports a change once.
      expect(yield* kept.ownView(linkedHelper, viewIn("codex", "agent-full-access"))).toBe(true);
      expect(yield* kept.helperAccessOf(linkedHelper)).toBe("own");
      expect(yield* kept.ownView(linkedHelper, viewIn("codex", "agent-full-access"))).toBe(false);
      // Helper asks never duplicate into waiting via ownViews.
      expect(yield* SubscriptionRef.get(kept.waiting)).toEqual([]);

      // Switching to plan (read-only) clears stored access to undefined; Asks maps to "asks".
      expect(yield* kept.ownView(linkedHelper, viewIn("codex", "plan"))).toBe(true);
      expect(yield* kept.helperAccessOf(linkedHelper)).toBeUndefined();
      expect(yield* kept.ownView(linkedHelper, viewIn("codex", "read-only"))).toBe(true);
      expect(yield* kept.helperAccessOf(linkedHelper)).toBe("asks");
      expect(yield* kept.ownView(linkedHelper, viewIn("codex", "agent"))).toBe(true);
      expect(yield* kept.helperAccessOf(linkedHelper)).toBe("decides");
      expect(yield* kept.ownView(linkedHelper, viewIn("claude", "default"))).toBe(true);
      expect(yield* kept.helperAccessOf(linkedHelper)).toBe("asks");

      // Local helpers are ignored here: they use their parent's access.
      expect(yield* kept.ownView(localHelper, viewIn("codex", "agent-full-access"))).toBe(false);
      expect(yield* kept.helperAccessOf(localHelper)).toBeUndefined();

      // Closing the linked helper forgets its stored access and reports the change.
      expect(yield* kept.forgetHelpers([linkedHelper])).toBe(true);
      expect(yield* kept.helperAccessOf(linkedHelper)).toBeUndefined();
      expect(yield* kept.forgetHelpers([linkedHelper])).toBe(false);

      // Process end clears any remaining helper access.
      expect(yield* kept.ownView(linkedHelper, viewIn("claude", "bypassPermissions"))).toBe(true);
      expect(yield* kept.helperAccessOf(linkedHelper)).toBe("own");
      yield* kept.processEnded;
      expect(yield* kept.helperAccessOf(linkedHelper)).toBeUndefined();

      // Pending mid-turn downgrade on Codex narrows immediately; widening waits for current.
      expect(yield* kept.ownView(linkedHelper, viewIn("codex", "agent-full-access"))).toBe(true);
      expect(yield* kept.helperAccessOf(linkedHelper)).toBe("own");
      expect(
        yield* kept.ownView(
          linkedHelper,
          viewIn("codex", "agent-full-access", { state: "pending", when: "turn", value: "agent" }),
        ),
      ).toBe(true);
      expect(yield* kept.helperAccessOf(linkedHelper)).toBe("decides");
      // Downgrade to Asks while Codex still runs Own yields undefined (no matterAsks until applied).
      expect(
        yield* kept.ownView(
          linkedHelper,
          viewIn("codex", "agent-full-access", {
            state: "pending",
            when: "turn",
            value: "read-only",
          }),
        ),
      ).toBe(true);
      expect(yield* kept.helperAccessOf(linkedHelper)).toBeUndefined();
      // Once the next turn starts in Asks, known access becomes "asks".
      expect(yield* kept.ownView(linkedHelper, viewIn("codex", "read-only"))).toBe(true);
      expect(yield* kept.helperAccessOf(linkedHelper)).toBe("asks");
      // Pending widening from Asks to Own does not widen before current switches.
      expect(
        yield* kept.ownView(
          linkedHelper,
          viewIn("codex", "read-only", {
            state: "pending",
            when: "turn",
            value: "agent-full-access",
          }),
        ),
      ).toBe(false);
      expect(yield* kept.helperAccessOf(linkedHelper)).toBe("asks");
      // Refused downgrade held at needsChoice (or failed narrower choice) fails closed even if current stays Own.
      expect(yield* kept.ownView(linkedHelper, viewIn("codex", "agent-full-access"))).toBe(true);
      expect(yield* kept.helperAccessOf(linkedHelper)).toBe("own");
      expect(
        yield* kept.ownView(
          linkedHelper,
          viewIn(
            "codex",
            "agent-full-access",
            {
              state: "failed",
              value: "read-only",
              problem: { code: "MODE_REFUSED", message: "refused" },
            },
            { state: "needsChoice", option: "mode", saved: "read-only" },
          ),
        ),
      ).toBe(true);
      expect(yield* kept.helperAccessOf(linkedHelper)).toBeUndefined();
      // Even without needsChoice yet, a failed narrower choice fails closed.
      expect(yield* kept.ownView(linkedHelper, viewIn("codex", "agent-full-access"))).toBe(true);
      expect(
        yield* kept.ownView(
          linkedHelper,
          viewIn("codex", "agent-full-access", {
            state: "failed",
            value: "agent",
            problem: { code: "MODE_REFUSED", message: "refused" },
          }),
        ),
      ).toBe(true);
      expect(yield* kept.helperAccessOf(linkedHelper)).toBeUndefined();
      // MODE_REFUSED failed connection and needsAccess also fail closed.
      expect(yield* kept.ownView(linkedHelper, viewIn("codex", "agent-full-access"))).toBe(true);
      expect(
        yield* kept.ownView(
          linkedHelper,
          viewIn("codex", "agent-full-access", undefined, { state: "needsAccess" }),
        ),
      ).toBe(true);
      expect(yield* kept.helperAccessOf(linkedHelper)).toBeUndefined();
      expect(yield* kept.ownView(linkedHelper, viewIn("codex", "agent-full-access"))).toBe(true);
      expect(
        yield* kept.ownView(
          linkedHelper,
          viewIn("codex", "agent-full-access", undefined, {
            state: "failed",
            problem: { code: "MODE_REFUSED", message: "refused" },
          }),
        ),
      ).toBe(true);
      expect(yield* kept.helperAccessOf(linkedHelper)).toBeUndefined();
    }),
);

it.effect(
  "hostPortsLayer OwnAgents.access resolves local helpers to their parent and linked helpers to their own mode, and runsOn each helper to its own engine",
  () =>
    Effect.gen(function* () {
      const installation = "d".repeat(32);
      const quarkHelper: HelperConversation = {
        kind: "helper",
        parent: { kind: "quark", installation, key: "t1", record: "e".repeat(32) },
        helper: "f".repeat(32),
      };
      let linkedMode: AgentAccess | undefined = "own";
      const layer = hostPortsLayer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(Home, { path: "/tmp/unused" } as unknown as Home["Service"]),
            Layer.succeed(HomeFiles, {
              // Every helper on Codex, under an agent on Claude.
              readFile: (path: string) =>
                Effect.succeed({
                  access: "decides",
                  engine: path.includes("helpers") ? "codex" : "claude",
                }),
            } as unknown as HomeFiles["Service"]),
            Layer.succeed(QuarkStates, {
              installed: { get: Effect.succeed([]) },
            } as unknown as QuarkStates["Service"]),
            Layer.succeed(Agent, {
              accessOf: (target: "matter" | { installation: string; key: string }) =>
                Effect.succeed(target === "matter" ? ("own" as const) : ("decides" as const)),
              helperAccessOf: () => Effect.sync(() => linkedMode),
            } as unknown as Agent["Service"]),
            MainNews.layer,
            Layer.succeed(QuietTurns, {} as QuietTurns["Service"]),
            Layer.succeed(Scheduler, {} as Scheduler["Service"]),
            Layer.succeed(ForksInProgress, {} as ForksInProgress["Service"]),
            Layer.succeed(EndpointAccess, {} as EndpointAccess["Service"]),
            Layer.succeed(Confirmations, {} as Confirmations["Service"]),
            Layer.succeed(QuarkSecrets, {} as QuarkSecrets["Service"]),
            Layer.succeed(WebDesk, {} as WebDesk["Service"]),
            Layer.succeed(WebRoutes, {} as WebRoutes["Service"]),
            Layer.succeed(QuarkNotices, {} as QuarkNotices["Service"]),
            Layer.succeed(Windows, {} as Windows["Service"]),
            Layer.succeed(Palettes, {} as Palettes["Service"]),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const ownAgents = yield* OwnAgents;
        const asMatterHelper: Caller = { kind: "agent", conversation: localHelper };
        const asQuarkHelper: Caller = { kind: "agent", conversation: quarkHelper };
        const asLinkedHelper: Caller = { kind: "agent", conversation: linkedHelper };
        const asDirectComputer: Caller = { kind: "computer", device: DEVICE, name: "Studio" };

        expect(yield* ownAgents.access(asMatterHelper)).toBe("own");
        expect(yield* ownAgents.access(asQuarkHelper)).toBe("decides");
        expect(yield* ownAgents.access(asLinkedHelper)).toBe("own");
        expect(yield* ownAgents.helperAccess(linkedHelper)).toBe("own");
        expect(yield* ownAgents.access(asDirectComputer)).toBe("decides");

        // A card names the parent's engine; whose connectors it reads is its own's.
        expect(yield* ownAgents.engineOf(asMatterHelper)).toBe("claude");
        expect(yield* ownAgents.runsOn(asMatterHelper)).toBe("codex");
        expect(yield* ownAgents.runsOn(asLinkedHelper)).toBe("codex");
        expect(yield* ownAgents.runsOn(MATTER_AGENT)).toBe("claude");
        expect(yield* ownAgents.runsOn(asDirectComputer)).toBeUndefined();

        linkedMode = undefined;
        expect(yield* ownAgents.access(asLinkedHelper)).toBe("asks");
        expect(yield* ownAgents.helperAccess(linkedHelper)).toBeUndefined();
      }).pipe(Effect.provide(layer));
    }),
);
