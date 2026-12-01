import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import { Desk } from "../src/service.js";

it.effect("the window opens Desk and another agent hands it a distinct task", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: join(import.meta.dirname, "..") });
    yield* quark.call(Desk.open);
    expect(quark.agents.messages).toEqual([]);
    yield* quark.agent.call(Desk.hand, { task: "Sum up the week" });
    yield* quark.ownAgent("desk").call(Desk.hand, { task: "Plan Monday" });
    expect(quark.agents.messages).toEqual([
      { kind: "quark", key: "desk", text: "Sum up the week" },
      { kind: "quark", key: "desk", text: "Plan Monday" },
    ]);
  }),
);
