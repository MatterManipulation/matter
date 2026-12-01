import * as Effect from "effect/Effect";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { expect, test, vi } from "vitest";
import { Kit } from "../src/server/kit.ts";
import { owners } from "./main-owners.ts";
import { tempFolder } from "./temp-folder.ts";

// The kit's preparation dies, as a staging folder that can't be removed makes it.
vi.mock("../src/installer/kit.ts", async (original) => ({
  ...(await original<typeof import("../src/installer/kit.ts")>()),
  prepareKit: () => Effect.die(new Error("The staging folder couldn't be removed")),
}));

test("a kit whose preparation dies says it failed, never preparing for good", async () => {
  const home = await tempFolder("kit-dies");
  const { layer } = await owners(home);
  const runtime = ManagedRuntime.make(layer);
  try {
    await runtime.context();
    await runtime.runPromise(Effect.exit(Kit.use((kit) => kit.packages)));
    expect(
      await runtime.runPromise(Kit.use((kit) => SubscriptionRef.get(kit.state))),
    ).toMatchObject({ status: "failed" });
  } finally {
    await runtime.dispose();
  }
});
