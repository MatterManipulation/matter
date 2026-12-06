import * as Schema from "effect/Schema";
import { gluonAddressSchema } from "./gluons-schema.ts";

/** Parts an agent reads after a method's value, in attachment order. An
 * image with `audience: "agent"` is for the agent alone, to check its own
 * work: the model gets it as any other, and the person's conversation keeps
 * and draws none of it. */
export type CallPart =
  | { readonly text: string }
  | { readonly image: Uint8Array; readonly mimeType: string; readonly audience?: "agent" }
  | { readonly gluon: { readonly kind: string; readonly id: string } };

/** Images cross Node's JSON channel as base64, never as paths. */
export const callPartsSchema = Schema.Array(
  Schema.Union([
    Schema.Struct({ text: Schema.String }),
    Schema.Struct({
      image: Schema.String,
      mimeType: Schema.String,
      audience: Schema.optionalKey(Schema.Literal("agent")),
    }),
    Schema.Struct({ gluon: gluonAddressSchema.mapFields(({ kind, id }) => ({ kind, id })) }),
  ]),
);
export type WireCallPart = (typeof callPartsSchema.Type)[number];
