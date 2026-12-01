import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { expect } from "vitest";
import { wholeFiles } from "./home.ts";
import { owner, setup } from "./quark-session-harness.ts";

it.effect(
  "an agent its quark opened with access read gives its side questions and helpers its folder as one whose programs it runs none of, and any other agent doesn't",
  () =>
    Effect.gen(function* () {
      const { sessions, descriptor, parents } = yield* setup();
      yield* sessions.get(owner("reviewer"), { ...descriptor, access: "read" }, "t");
      yield* sessions.get(owner("builder"), descriptor, "t");
      const [reviewer, builder] = parents;
      if (!(reviewer && builder)) throw new Error("Both agents should have opened");
      expect(yield* sessions.parentOf(reviewer)).toMatchObject({
        folder: descriptor.folder,
        untrustedFolder: true,
      });
      expect((yield* sessions.heldOf(reviewer)).untrustedFolder).toBe(true);
      expect(yield* sessions.parentOf(builder)).not.toHaveProperty("untrustedFolder");
      expect(yield* sessions.heldOf(builder)).not.toHaveProperty("untrustedFolder");
      yield* sessions.closeInstallation("inst-a");
    }).pipe(Effect.provide(wholeFiles)),
);
