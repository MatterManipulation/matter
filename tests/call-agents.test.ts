import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import { CallAgents } from "../src/quark-host/call-agents.ts";
import {
  type Caller,
  computerHelperSession,
  computerSession,
  MATTER_AGENT,
  toolCallerFor,
} from "../src/quark-host/callers.ts";
import { HostPorts, OwnAgents } from "../src/quark-host/ports.ts";
import type { QuarkProcess } from "../src/quark-host/process-handle.ts";
import type { AgentAccess } from "../src/sdk/agents.ts";
import type { CallAgentChange } from "../src/sdk/call-agent.ts";
import type { HelperConversation } from "../src/sdk/conversations.ts";

it.effect("a mode change that comes while the quarks are told of the last is told too", () =>
  Effect.gen(function* () {
    let access: AgentAccess = "asks";
    let changed = () => {};
    /** Held reads: the next read waits for its release, saying it began. */
    let held: { began: Deferred.Deferred<void>; release: Deferred.Deferred<void> } | undefined;
    const agents = Layer.effect(
      OwnAgents,
      Effect.map(OwnAgents.use(Effect.succeed), (none) =>
        OwnAgents.of({
          ...none,
          access: () =>
            Effect.suspend(() => {
              const now = access;
              const hold = held;
              held = undefined;
              return hold
                ? Deferred.succeed(hold.began, undefined).pipe(
                    Effect.andThen(Deferred.await(hold.release)),
                    Effect.as(now),
                  )
                : Effect.succeed(now);
            }),
          changed: (heard) =>
            Effect.sync(() => {
              changed = heard;
            }),
        }),
      ),
    ).pipe(Layer.provide(HostPorts.layerNone));
    yield* Effect.gen(function* () {
      const callAgents = yield* CallAgents;
      const told: string[] = [];
      yield* callAgents.of(MATTER_AGENT, "notes");
      yield* callAgents.hear("notes", {
        tell: {
          callAgentChanged: (change: { access?: AgentAccess }) =>
            void told.push(change.access ?? "gone"),
        },
      } as unknown as QuarkProcess);
      // The person lets it decide; the quarks are told once the news settles.
      access = "decides";
      const began = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      held = { began, release };
      changed();
      yield* TestClock.adjust(250);
      yield* Deferred.await(began);
      // While that read is out, the person lets it act on its own.
      access = "own";
      changed();
      yield* Deferred.succeed(release, undefined);
      yield* TestClock.adjust(250);
      for (let n = 0; n < 10; n++) yield* Effect.yieldNow;
      expect(told).toEqual(["decides", "own"]);
    }).pipe(Effect.provide(CallAgents.layer.pipe(Layer.provide(agents))));
  }),
);

it.effect(
  "a local helper calling before its parent stamps and tracks the parent's access and deletion",
  () =>
    Effect.gen(function* () {
      const installation = "a".repeat(32);
      const quarkParent = {
        kind: "quark" as const,
        installation,
        key: "thread-1",
        record: "r".repeat(32),
      };
      const localHelper: Caller = {
        kind: "agent",
        conversation: { kind: "helper", parent: quarkParent, helper: "b".repeat(32) },
      };
      let parentAccess: AgentAccess = "own";
      let changed = () => {};
      let deleted = (_: { readonly installation: string; readonly key: string }) => {};
      const seenCallers: Caller[] = [];
      const agents = Layer.effect(
        OwnAgents,
        Effect.map(OwnAgents.use(Effect.succeed), (none) =>
          OwnAgents.of({
            ...none,
            describe: () =>
              Effect.succeed({
                record: quarkParent.record,
                quark: { id: "code", title: "Code" },
                name: "Thread 1",
              }),
            access: (caller) =>
              Effect.sync(() => {
                seenCallers.push(caller);
                return caller.kind === "agent" && caller.conversation.kind === "quark"
                  ? parentAccess
                  : "asks";
              }),
            changed: (heard) =>
              Effect.sync(() => {
                changed = heard;
              }),
            deleted: (heard) =>
              Effect.sync(() => {
                deleted = heard;
              }),
          }),
        ),
      ).pipe(Layer.provide(HostPorts.layerNone));
      yield* Effect.gen(function* () {
        const callAgents = yield* CallAgents;
        const told: CallAgentChange[] = [];
        const stamped = yield* callAgents.of(localHelper, "browser");
        expect(stamped.known).toEqual({
          id: `quark-agent:${installation}/thread-1/${quarkParent.record}`,
          kind: "quark",
          quark: { id: "code", title: "Code" },
          name: "Thread 1",
          access: "own",
        });
        expect(seenCallers).toEqual([{ kind: "agent", conversation: quarkParent }]);
        yield* callAgents.hear("browser", {
          tell: { callAgentChanged: (change: CallAgentChange) => void told.push(change) },
        } as unknown as QuarkProcess);
        parentAccess = "decides";
        changed();
        yield* TestClock.adjust(250);
        for (let n = 0; n < 10; n++) yield* Effect.yieldNow;
        deleted({ installation, key: "thread-1" });
        for (let n = 0; n < 10; n++) yield* Effect.yieldNow;
        expect(told).toEqual([
          { agent: stamped.known.id, access: "decides" },
          { agent: stamped.known.id, gone: true },
        ]);
      }).pipe(Effect.provide(CallAgents.layer.pipe(Layer.provide(agents))));
    }),
);

it.effect(
  "a linked helper gets its own session, its own access, and matterAsks only when known to be Asks",
  () =>
    Effect.gen(function* () {
      const device = "6f0c1a52-1111-4c2b-9a3e-1d2c3b4a5f60";
      const tree = "a".repeat(32);
      const helperId = "b".repeat(32);
      const helperConv: HelperConversation = {
        kind: "helper",
        parent: { kind: "computer", device, tree },
        helper: helperId,
      };
      const linkedHelper: Caller = {
        kind: "agent",
        conversation: helperConv,
        from: "Matter on Studio",
        life: "life-one",
      };
      const reopenedHelper: Caller = {
        kind: "agent",
        conversation: helperConv,
        from: "Matter on Studio",
        life: "life-two",
      };
      const directComputer: Caller = { kind: "computer", device, name: "Matter on Studio" };
      let known: AgentAccess | undefined = "own";
      let changed: (immediate?: boolean) => void = () => {};
      const agents = Layer.effect(
        OwnAgents,
        Effect.map(OwnAgents.use(Effect.succeed), (none) =>
          OwnAgents.of({
            ...none,
            access: (caller) =>
              Effect.sync(() => (caller.kind === "computer" ? "decides" : (known ?? "asks"))),
            helperAccess: () => Effect.sync(() => known),
            changed: (heard) =>
              Effect.sync(() => {
                changed = heard;
              }),
          }),
        ),
      ).pipe(Layer.provide(HostPorts.layerNone));
      yield* Effect.gen(function* () {
        const callAgents = yield* CallAgents;
        const told: CallAgentChange[] = [];
        const direct = yield* callAgents.of(directComputer, "browser");
        const own = yield* callAgents.of(linkedHelper, "browser");
        const stableId = `outside:${computerHelperSession(device, tree, helperId)}`;
        expect(direct.known).toEqual({
          id: `outside:${computerSession(device)}`,
          kind: "outside",
          session: computerSession(device),
          name: "Matter on Studio",
          access: "decides",
        });
        expect(own.known).toEqual({
          id: `outside:${computerHelperSession(device, tree, helperId, "life-one")}`,
          kind: "outside",
          session: computerHelperSession(device, tree, helperId, "life-one"),
          name: "Matter on Studio",
          conversation: stableId,
          access: "own",
        });
        expect(own.known.id).not.toBe(direct.known.id);
        expect(
          yield* toolCallerFor(linkedHelper, "i".repeat(32), () => Effect.die("unused")),
        ).toEqual({
          kind: "outside",
          session: computerHelperSession(device, tree, helperId, "life-one"),
        });
        yield* callAgents.hear("browser", {
          tell: { callAgentChanged: (change: CallAgentChange) => void told.push(change) },
        } as unknown as QuarkProcess);
        // Narrowing on a call pushes CallAgentChanged immediately (no 250 ms wait); known "asks" sets matterAsks.
        known = "asks";
        const asks = yield* callAgents.of(linkedHelper, "browser");
        expect(asks.known).toMatchObject({ access: "asks", matterAsks: true });
        expect(told).toEqual([{ agent: own.known.id, access: "asks" }]);
        // Read/plan/unknown fallback (undefined) falls back to "asks" WITHOUT matterAsks.
        known = undefined;
        const fallback = yield* callAgents.of(linkedHelper, "browser");
        expect(fallback.known).toEqual({
          id: own.known.id,
          kind: "outside",
          session: computerHelperSession(device, tree, helperId, "life-one"),
          name: "Matter on Studio",
          conversation: stableId,
          access: "asks",
        });
        expect("matterAsks" in fallback.known).toBe(false);
        // Immediate change notification (helperAccessChanged) refreshes with zero debounce.
        known = "decides";
        changed(true);
        for (let n = 0; n < 10; n++) yield* Effect.yieldNow;
        expect(told).toEqual([
          { agent: own.known.id, access: "asks" },
          { agent: own.known.id, access: "decides" },
        ]);
        // Closing a linked tree sends gone; reopening mints a fresh life ID with the same stable conversation.
        yield* callAgents.gone(
          (caller) =>
            caller.kind === "agent" &&
            caller.conversation.kind === "helper" &&
            caller.conversation.parent.kind === "computer" &&
            caller.conversation.parent.tree === tree,
        );
        const reopened = yield* callAgents.of(reopenedHelper, "browser");
        expect(reopened.known.id).toBe(
          `outside:${computerHelperSession(device, tree, helperId, "life-two")}`,
        );
        expect(reopened.known.id).not.toBe(own.known.id);
        expect(reopened.known).toMatchObject({ conversation: stableId });
        expect(told).toEqual([
          { agent: own.known.id, access: "asks" },
          { agent: own.known.id, access: "decides" },
          { agent: own.known.id, gone: true },
        ]);
      }).pipe(Effect.provide(CallAgents.layer.pipe(Layer.provide(agents))));
    }),
);
