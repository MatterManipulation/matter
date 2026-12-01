import * as Schema from "effect/Schema";
import { expect, test } from "vitest";
import { contractsOf } from "../src/sdk/build/declared-contracts.ts";
import { publicInterface } from "../src/sdk/public-interface.ts";
import type { Wire } from "../src/sdk/service.ts";

const contract = (by: Wire) =>
  publicInterface(
    { provider: "provider", name: "count" },
    {
      v1: {
        read: { output: Schema.Int },
        add: { input: { by }, output: Schema.Int },
        state: Schema.Int,
      },
    },
  );
const declarations = (service: ReturnType<typeof contract>["v1"], provider: boolean) =>
  contractsOf(provider ? "provider" : "consumer", {
    services: provider ? [service] : [],
    uses: provider ? [] : [service],
  });

test("a provider and consumer record matching member shapes and versions without bindings", () => {
  const count = contract(Schema.Int);
  const offered = declarations(count.v1, true).exports?.["provider.count"]?.["1"];
  const used = declarations(count.v1, false);
  expect(Object.keys(offered ?? {})).toEqual(["read", "add", "state"]);
  expect(used.optionalDependencies).toEqual({
    provider: { "provider.count": { version: 1, members: offered } },
  });
  expect("bindings" in used).toBe(false);
});

test("fingerprints ignore descriptions but retain each member's wire shape", () => {
  const shapes = (by: Wire) =>
    declarations(contract(by).v1, true).exports?.["provider.count"]?.["1"];
  const before = shapes(Schema.Int);
  expect(shapes(Schema.Int.annotate({ description: "An amount" }))).toEqual(before);
  const changed = shapes(Schema.String);
  expect(changed?.add).not.toBe(before?.add);
  expect(changed?.read).toBe(before?.read);
  expect(changed?.state).toBe(before?.state);
});
