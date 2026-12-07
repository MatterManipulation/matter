import { expect, it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { quarkMessageSchema } from "../src/quark-host/process-protocol.ts";
import { Failure, QuarkRpcs } from "../src/quark-host/rpc.ts";

const options = { arbitrary: { seed: "matter-quark-wire-20261111", runs: 40, size: 8 } };
const invoke = [...QuarkRpcs.requests.values()].find((rpc) => rpc._tag === "Invoke");
if (!invoke) throw new Error("The quark call protocol has no Invoke");

// Invoke is the envelope every quark method call crosses. Its opaque Passed
// fields already came through Node's JSON channel; give those holes JSON
// arbitraries and generate the remaining fields from the real RPC schemas.
const payload = Schema.Struct({
  ...invoke.payloadSchema.fields,
  input: Schema.optionalKey(Schema.MutableJson),
  caller: Schema.Union([
    Schema.Struct({ kind: Schema.Literals(["matter", "window", "agent"]) }),
    Schema.Struct({ kind: Schema.Literal("quark"), quark: Schema.String, title: Schema.String }),
  ]),
});
const answer = Schema.Struct({
  ...invoke.successSchema.fields,
  value: Schema.optionalKey(Schema.MutableJson),
  parts: Schema.optionalKey(Schema.MutableJson),
});
const failure = Schema.Struct({
  ...Failure.fields,
  detail: Schema.optionalKey(Schema.MutableJson),
});

it.effect.prop(
  "Invoke payloads survive the quark call wire codec",
  {
    message: Arbitrary.schema(payload).pipe(
      Arbitrary.map((value) => JSON.parse(JSON.stringify(value)) as typeof value),
    ),
  },
  ({ message }) =>
    Effect.sync(() => {
      const codec = Schema.toCodecJson(invoke.payloadSchema);
      const encoded = Schema.encodeSync(codec)(message);
      expect(Schema.decodeUnknownSync(codec)(JSON.parse(JSON.stringify(encoded)))).toEqual(message);
    }),
  options,
);

it.effect.prop(
  "every quark event kind survives its strict wire codec",
  { message: quarkMessageSchema },
  ({ message }) =>
    Effect.sync(() => {
      const codec = Schema.toCodecJson(quarkMessageSchema);
      const encoded = Schema.encodeSync(codec)(message);
      expect(
        Schema.decodeUnknownSync(codec)(JSON.parse(JSON.stringify(encoded)), {
          onExcessProperty: "error",
        }),
      ).toEqual(message);
    }),
  options,
);

// The result codec is RPC's actual schema, including Cause's three failure
// reasons, rather than a second hand-written response schema.
it.effect.prop(
  "success, refusal, defect and interruption survive Invoke's result codec",
  {
    answer,
    failure,
    defect: Schema.String,
    fiberId: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1024 })),
  },
  ({ answer, failure, defect, fiberId }) =>
    Effect.sync(() => {
      const codec = Schema.toCodecJson(Rpc.exitSchema(invoke));
      const results = [
        Exit.succeed(answer),
        Exit.fail(failure),
        Exit.die(defect),
        Exit.interrupt(fiberId),
      ];
      for (const result of results) {
        const encoded = Schema.encodeSync(codec)(result);
        expect(Schema.decodeUnknownSync(codec)(JSON.parse(JSON.stringify(encoded)))).toEqual(
          result,
        );
      }
    }),
  options,
);
