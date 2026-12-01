import { expect, it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Rpc from "effect/rpc/Rpc";
import type * as RpcMessage from "effect/rpc/RpcMessage";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Schema from "effect/Schema";
import { quarkMessageSchema } from "../src/quark-host/process-protocol.ts";
import { Failure, QuarkRpcs } from "../src/quark-host/rpc.ts";

// The first generated failure shrank to { _tag: "Ack", requestId: -0 }.
// JSON has one zero: normalise generated envelopes before checking the JSON law.
it.effect("the shrunk negative-zero request ID crosses JSON as zero", () =>
  Effect.sync(() => {
    const transport = RpcSerialization.json.makeUnsafe();
    const encoded = transport.encode({ _tag: "Ack", requestId: -0 });
    if (encoded === undefined) throw new Error("A frame was dropped");
    expect(transport.decode(encoded)).toEqual([{ _tag: "Ack", requestId: 0 }]);
  }),
);

const options = { arbitrary: { seed: "matter-quark-wire-20261111", runs: 100, size: 8 } };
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
const requestId = Schema.Union([Schema.String, Schema.Int]);
const exit = <S extends Schema.Top>(result: S) =>
  Schema.Struct({ _tag: Schema.Literal("Exit"), requestId, exit: result });

// One property per kind guarantees coverage of the whole transport vocabulary,
// including cancellation and defect frames. Matter uses Request/Exit and its
// event lane; it disables RPC streams and keepalives in channel.ts.
const messages = {
  Request: Schema.Struct({
    _tag: Schema.Literal("Request"),
    id: requestId,
    tag: Schema.Literal("Invoke"),
    payload,
    headers: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
    traceId: Schema.optionalKey(Schema.String),
    spanId: Schema.optionalKey(Schema.String),
    sampled: Schema.optionalKey(Schema.Boolean),
  }),
  Ack: Schema.Struct({ _tag: Schema.Literal("Ack"), requestId }),
  Interrupt: Schema.Struct({ _tag: Schema.Literal("Interrupt"), requestId }),
  Ping: Schema.Struct({ _tag: Schema.Literal("Ping") }),
  Eof: Schema.Struct({ _tag: Schema.Literal("Eof") }),
  Chunk: Schema.Struct({
    _tag: Schema.Literal("Chunk"),
    requestId,
    values: Schema.Array(Schema.MutableJson),
  }),
  Exit: exit(Schema.Struct({ _tag: Schema.Literal("Success"), value: answer })),
  Defect: Schema.Struct({ _tag: Schema.Literal("Defect"), defect: Schema.MutableJson }),
  Pong: Schema.Struct({ _tag: Schema.Literal("Pong") }),
} satisfies Record<
  Exclude<
    (RpcMessage.FromClientEncoded | RpcMessage.FromServerEncoded)["_tag"],
    "ClientProtocolError"
  >,
  Schema.Top
>;

// Use the same JSON codecs as channel.ts, then serialise the whole envelope as
// Node's JSON IPC does. This detects losses in the actual call codecs as well
// as optional fields or JSON scalars in the envelope.
for (const [kind, schema] of Object.entries(messages)) {
  it.effect.prop(
    `${kind} frames survive the quark call wire codec`,
    {
      message: Arbitrary.schema(schema).pipe(
        Arbitrary.map((value) => JSON.parse(JSON.stringify(value)) as typeof value),
      ),
    },
    ({ message }) =>
      Effect.sync(() => {
        const codec = Schema.toCodecJson(schema);
        const encoded = Schema.encodeSync(codec)(message);
        const transport = RpcSerialization.json.makeUnsafe();
        const bytes = transport.encode(encoded);
        if (bytes === undefined) throw new Error("A frame was dropped");
        const [raw] = transport.decode(bytes);
        const received = Schema.decodeUnknownSync(codec)(raw);
        expect(received).toEqual(message);
        if (message._tag === "Request") {
          const callCodec = Schema.toCodecJson(invoke.payloadSchema);
          const encodedCall = Schema.encodeSync(callCodec)(message.payload);
          expect(
            Schema.decodeUnknownSync(callCodec)(JSON.parse(JSON.stringify(encodedCall))),
          ).toEqual(message.payload);
        }
        if (message._tag === "Exit") {
          const callCodec = Schema.toCodecJson(invoke.successSchema);
          const encodedCall = Schema.encodeSync(callCodec)(message.exit.value);
          expect(
            Schema.decodeUnknownSync(callCodec)(JSON.parse(JSON.stringify(encodedCall))),
          ).toEqual(message.exit.value);
        }
      }),
    options,
  );
}

it.effect.prop(
  "coded and unexpected failures survive the call's refusal codec",
  { message: failure },
  ({ message }) =>
    Effect.sync(() => {
      const codec = Schema.toCodecJson(Failure);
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
