import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import { expectTypeOf } from "vitest";
import {
  Confirmations,
  HostPorts,
  Notices,
  OwnAgents,
  PaletteSink,
  SecretRequests,
  WebPages,
  Windows,
} from "../src/quark-host/ports.ts";
import type { hostLayer } from "../src/quark-host/quark-host.ts";
import type { ConfirmationAnswers } from "../src/server/confirmation-answers.ts";

// A host that main gives nothing, as a quark's tests run one: each port
// answers as the host did when main's callback was absent.
const quark = { id: "notes", installation: "i1", revision: "r1" };

it.effect("with nobody to answer, a card times out at once", () =>
  Effect.gen(function* () {
    const asked = yield* Confirmations.use((cards) =>
      cards.ask(quark, { title: "Send?", rows: [], confirmLabel: "Send" }, undefined),
    );
    expect(asked.waiting).toBe(false);
    expect(yield* asked.outcome).toEqual({ decision: "timeout" });
  }).pipe(Effect.scoped, Effect.provide(HostPorts.layerNone)),
);

it.effect("with no store, a secret request is refused as storage that's unavailable", () =>
  Effect.gen(function* () {
    const refused = yield* Effect.flip(
      SecretRequests.use((store) => store.request(quark, { action: "get", key: "token" })),
    );
    expect(refused).toMatchObject({ code: "SECRET_STORE_UNAVAILABLE" });
  }).pipe(Effect.provide(HostPorts.layerNone)),
);

it.effect(
  "with no agents, a quark's requests of them are refused, and it is told every agent asks",
  () =>
    Effect.gen(function* () {
      const agents = yield* OwnAgents;
      expect(yield* Effect.flip(agents.generate(quark, { prompt: "Hi" } as never))).toMatchObject({
        code: "GENERATE_UNAVAILABLE",
        reason: "signed-out",
      });
      expect(yield* Effect.flip(agents.request(quark, { op: "list" }))).toMatchObject({
        code: "AGENTS_UNAVAILABLE",
      });
      expect(
        yield* Effect.flip(agents.tell({ id: "notes", title: "Notes" }, { kind: "matter" }, "Hi")),
      ).toMatchObject({
        code: "AGENT_UNAVAILABLE",
      });
      expect(
        yield* Effect.flip(agents.describe({ installation: "i2", key: "main" })),
      ).toMatchObject({ code: "AGENT_UNKNOWN" });
      expect(yield* agents.access({ kind: "outside", session: "s1" })).toBe("asks");
      yield* agents.release(quark);
    }).pipe(Effect.provide(HostPorts.layerNone)),
);

it.effect(
  "with no window, web pages, notifications and windows are refused, and a palette goes nowhere",
  () =>
    Effect.gen(function* () {
      const pages = yield* WebPages.use((web) => web.open(quark, () => {}));
      expect(
        yield* Effect.flip(pages.request({ op: "close", handle: "0".repeat(32) } as never, false)),
      ).toMatchObject({ code: "WEB_UNAVAILABLE" });
      expect(
        yield* Effect.flip(
          Notices.use((notices) => notices.notify(quark, { title: "Done" } as never)),
        ),
      ).toMatchObject({ code: "NOTIFICATIONS_UNAVAILABLE" });
      expect(
        yield* Effect.flip(
          Windows.use((windows) => windows.request({ action: "open", quark: "notes" } as never)),
        ),
      ).toMatchObject({ code: "NO_WINDOW" });
      yield* PaletteSink.use((sink) => sink.published(quark, 1, [], undefined));
    }).pipe(Effect.scoped, Effect.provide(HostPorts.layerNone)),
);

it("the host's layers can't require who answers a card: main's IPC alone holds it", () => {
  // What the host's family, and what it publishes, need of Matter.
  type HostNeeds =
    ReturnType<typeof hostLayer> extends Layer.Layer<infer _A, infer _E, infer R> ? R : never;
  expectTypeOf<Extract<HostNeeds, ConfirmationAnswers>>().toEqualTypeOf<never>();
  expectTypeOf<Extract<HostPorts, ConfirmationAnswers>>().toEqualTypeOf<never>();
});
