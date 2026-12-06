import * as Schema from "effect/Schema";
import { gluonAddressSchema } from "./gluons-schema.ts";

/** Parts an agent reads after a method's value, in attachment order. */
export type CallPart =
  | { readonly text: string }
  | { readonly image: Uint8Array; readonly mimeType: string }
  | { readonly gluon: { readonly kind: string; readonly id: string } };

/** Images cross Node's JSON channel as base64, never as paths. */
export const callPartsSchema = Schema.Array(
  Schema.Union([
    Schema.Struct({ text: Schema.String }),
    Schema.Struct({ image: Schema.String, mimeType: Schema.String }),
    Schema.Struct({ gluon: gluonAddressSchema.mapFields(({ kind, id }) => ({ kind, id })) }),
  ]),
);
export type WireCallPart = (typeof callPartsSchema.Type)[number];
