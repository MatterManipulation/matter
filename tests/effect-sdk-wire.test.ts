import { it } from "@effect/vitest";
import {
  CodedError,
  type CodedFailure,
  defineService,
  isMatterFailure,
  publicInterface,
} from "@matter/sdk";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expect, test } from "vitest";
import { attachedContent, checkedParts } from "../src/quark-host/call-parts.ts";
import { contractsOf } from "../src/sdk/build/declared-contracts.ts";
import { checkProvider } from "../src/sdk/build/provider.ts";
import { memberFingerprints, wireJsonSchema } from "../src/sdk/build/wire.ts";
import { inputJsonSchema } from "../src/sdk/build/wire-json-schema.ts";
import { arrivedFailure } from "../src/sdk/failures.ts";
import type { Wire } from "../src/sdk/service.ts";

class Full extends CodedError<Full>()("FULL", {
  fields: { limit: Schema.Int },
  message: "Full.",
}) {}

test("a declared failure arrives as its own class: its cause stays behind, each field in its JSON form", () => {
  class Unreachable extends CodedError<Unreachable>()("UNREACHABLE", {
    fields: { site: Schema.String, cause: Schema.Defect() },
    message: ({ site }) => `${site} didn't answer.`,
  }) {}
  class Late extends CodedError<Late>()("LATE", {
    fields: { by: Schema.FiniteFromString, note: Schema.optionalKey(Schema.String) },
    message: "Late.",
  }) {}
  const Site = defineService("site", { check: { errors: [Unreachable, Late] } });
  // As the quark's process sends a failure and JSON carries it.
  const crossed = (failure: CodedFailure) =>
    arrivedFailure(
      Site.check.errors,
      JSON.parse(
        JSON.stringify({ code: failure._tag, message: failure.message, detail: failure.detail }),
      ),
    );
  const unreachable = crossed(new Unreachable({ site: "a.example", cause: new Error("RESET") }));
  expect(unreachable).toBeInstanceOf(Unreachable);
  expect(unreachable).toMatchObject({ site: "a.example", message: "a.example didn't answer." });
  expect(isMatterFailure(unreachable)).toBe(false);
  const sent = new Late({ by: 3 });
  // A field crosses as its schema encodes it, and one left out stays out.
  expect(sent.detail).toEqual({ by: "3" });
  const late = crossed(sent);
  expect(late).toBeInstanceOf(Late);
  expect(late).toMatchObject({ by: 3 });
  // Fields that aren't the class's own leave it Matter's word for the code.
  const strange = arrivedFailure(Site.check.errors, {
    code: "LATE",
    message: "Late.",
    detail: { by: "soon" },
  });
  expect(strange).not.toBeInstanceOf(Late);
  expect(strange._tag).toBe("LATE");
});

test("a failure's fields cross whatever they are named, and a class that refuses what arrived leaves Matter's word", () => {
  class Built extends CodedError<Built>()("BUILT", {
    fields: { constructor: Schema.String },
    message: "Built.",
  }) {}
  class Picky extends CodedError<Picky>()("PICKY", {
    fields: { count: Schema.Int },
    message: "Picky.",
  }) {
    // This adversarial constructor must throw so the test proves decoding keeps the wire failure.
    // @effect-diagnostics-next-line overriddenSchemaConstructor:off
    constructor(fields: { readonly count: number }) {
      super(fields);
      // Thrown as anything a constructor may throw: here, what has no text.
      if (fields.count > 1) throw Object.create(null);
    }
  }
  const Site = defineService("site", { check: { errors: [Built, Picky] } });
  expect(new Built({ constructor: "a crane" }).detail).toEqual({ constructor: "a crane" });
  const arrived = (code: string, detail: object) =>
    arrivedFailure(Site.check.errors, { code, message: "As it was said.", detail });
  expect(arrived("BUILT", { constructor: "a crane" })).toBeInstanceOf(Built);
  expect(arrived("PICKY", { count: 1 })).toBeInstanceOf(Picky);
  const refused = arrived("PICKY", { count: 2 });
  expect(refused).not.toBeInstanceOf(Picky);
  expect(refused).toMatchObject({ _tag: "PICKY", message: "As it was said." });
});

test.each([
  ["a class of its own", Schema.instanceOf(Map), /its own kind/],
  ["a date", Schema.Date, /its own kind/],
  ["any value", Schema.Unknown, /any value/],
  ["any number", Schema.Number, /Schema.Finite/],
  ["a flagged pattern", Schema.String.check(Schema.isPattern(/^a/i)), /flags \(i\)/],
  ["a bigint", Schema.BigInt, /bigint/],
  ["undefined inside", Schema.Struct({ a: Schema.Undefined }), /optionalKey/],
  [
    "a record's flagged keys",
    Schema.Record(Schema.String.check(Schema.isPattern(/^a/i)), Schema.Int),
    /keys checks a pattern with flags/,
  ],
])("a schema that isn't plain JSON is refused, naming where: %s", (_, schema, reason) => {
  expect(() => wireJsonSchema(Schema.Struct({ field: schema }), "x")).toThrow(reason);
});

test("plain JSON schemas pass: finite numbers, integers, unions, tags and recursion", () => {
  interface Tree {
    readonly name: string;
    readonly children: readonly Tree[];
  }
  const Tree: Schema.Codec<Tree> = Schema.Struct({
    name: Schema.String.check(Schema.isPattern(/^[a-z]+$/)),
    children: Schema.Array(Schema.suspend((): Schema.Codec<Tree> => Tree)),
  });
  for (const schema of [
    Schema.Finite,
    Schema.Int,
    Schema.Union([
      Schema.Struct({ a: Schema.String }),
      Schema.Struct({ gone: Schema.Literal(true) }),
    ]),
    Schema.TaggedStruct("X", { at: Schema.String }),
    Tree,
  ])
    expect(() => wireJsonSchema(schema, "x")).not.toThrow();
});

const version = (members: Parameters<typeof publicInterface>[1]["v1"]) =>
  publicInterface({ provider: "p", name: "counter" }, { v1: members }).v1;

test("a member's fingerprint changes with its input, output, errors or state, and nothing else", () => {
  const base = memberFingerprints(
    version({
      add: { input: { by: Schema.Int }, output: Schema.Int },
      count: Schema.Struct({ n: Schema.Int }),
    }),
  );
  const changed = (members: Parameters<typeof version>[0]) => memberFingerprints(version(members));
  expect(changed({ add: { input: { by: Schema.Finite }, output: Schema.Int } }).add).not.toBe(
    base.add,
  );
  expect(changed({ add: { input: { by: Schema.Int }, output: Schema.Finite } }).add).not.toBe(
    base.add,
  );
  expect(
    changed({ add: { input: { by: Schema.Int }, output: Schema.Int, errors: [Full] } }).add,
  ).not.toBe(base.add);
  expect(changed({ count: Schema.Struct({ n: Schema.Finite }) }).count).not.toBe(base.count);
  // Policy and words aren't shape.
  const same = changed({
    add: {
      input: { by: Schema.Int.annotate({ description: "How much" }) },
      output: Schema.Int,
      permission: "count",
      timeout: "5 minutes",
      tool: { title: "Add", description: "Adds." },
    },
    count: Schema.Struct({ n: Schema.Int }),
    more: { output: Schema.Int },
  });
  expect([same.add, same.count]).toEqual([base.add, base.count]);
  // A field named like an annotation is shape like any other.
  const named = memberFingerprints(
    version({ label: { output: Schema.Struct({ title: Schema.String }) } }),
  );
  const renumbered = memberFingerprints(
    version({ label: { output: Schema.Struct({ title: Schema.Int }) } }),
  );
  expect(named.label).not.toBe(renumbered.label);
  expect(base.add).toMatch(/^[0-9a-f]{64}$/);
});

test("a contract's declared provider must be the quark whose package exports it", () => {
  const Counter = version({ read: { output: Schema.Int } });
  expect(() => checkProvider(Counter, "p")).not.toThrow();
  expect(() => checkProvider(Counter, "q")).toThrow(
    /names p as its provider, but it is q's contract/,
  );
});

test.each([
  [
    "Schema.isMinLength(2)",
    Schema.String.check(Schema.isMinLength(2)),
    "Schema.isMinCodePoints(2)",
  ],
  [
    "Schema.isMaxLength(80)",
    Schema.String.check(Schema.isMaxLength(80)),
    "Schema.isMaxCodePoints(80)",
  ],
  [
    "Schema.isBetweenLength(4, 4)",
    Schema.String.check(Schema.isBetweenLength(4, 4)),
    "Schema.isBetweenCodePoints(4, 4)",
  ],
])(
  "an input's string checking %s in UTF-16 units is refused, naming the code-point check",
  (_, field, instead) => {
    expect(() => inputJsonSchema(Schema.Struct({ field }), 1, "x")).toThrow(
      `x: input.field checks its length in UTF-16 units`,
    );
    expect(() => inputJsonSchema(Schema.Struct({ field }), 1, "x")).toThrow(`use ${instead}`);
  },
);

test("an input keeps a non-empty string, code points and an array's length, as JSON Schema states them", () => {
  const input = Schema.Struct({
    name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxCodePoints(80)),
    tags: Schema.Array(Schema.String).check(Schema.isMaxLength(5)),
  });
  expect(inputJsonSchema(input, 2, "x")).toMatchObject({
    properties: {
      name: { type: "string", minLength: 1, maxLength: 80 },
      tags: { type: "array", maxItems: 5 },
    },
  });
});

const countContract = (by: Wire) =>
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
const declarations = (service: ReturnType<typeof countContract>["v1"], provider: boolean) =>
  contractsOf(provider ? "provider" : "consumer", {
    services: provider ? [service] : [],
    uses: provider ? [] : [service],
  });

test("a provider and consumer record matching member shapes and versions without bindings", () => {
  const count = countContract(Schema.Int);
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
    declarations(countContract(by).v1, true).exports?.["provider.count"]?.["1"];
  const before = shapes(Schema.Int);
  expect(shapes(Schema.Int.annotate({ description: "An amount" }))).toEqual(before);
  const changed = shapes(Schema.String);
  expect(changed?.add).not.toBe(before?.add);
  expect(changed?.read).toBe(before?.read);
  expect(changed?.state).toBe(before?.state);
});

const oversizedImages = Array.from({ length: 64 }, () => ({
  image: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64"),
  mimeType: "image/png",
}));

test("a write's parts too many to pass say the write ran, so its caller checks before retrying", () => {
  expect(() =>
    checkedParts(oversizedImages, { manifest: { gluons: {} } } as never, "write"),
  ).toThrow(expect.objectContaining({ code: "RESULT_TOO_LARGE", detail: { effect: "write" } }));
});

it.effect(
  "a write's parts that fit as they came but not as the agent reads them say the write ran",
  () =>
    Effect.gen(function* () {
      const parts = [
        { text: "x".repeat(4_192_304) },
        ...Array.from({ length: 99 }, () => ({ text: "" })),
      ];
      expect(
        yield* Effect.flip(
          attachedContent(
            parts,
            { manifest: { gluons: {} }, installation: "i" } as never,
            () => Effect.succeed({}),
            "write",
          ),
        ),
      ).toMatchObject({ code: "RESULT_TOO_LARGE", detail: { effect: "write" } });
    }),
);
