import { publicInterface } from "@matter/sdk";
import * as Schema from "effect/Schema";

export const shelf = publicInterface(
  { provider: "gluon-provider", name: "shelf" },
  { v1: { put: { input: { name: Schema.String }, output: Schema.Struct({ id: Schema.String }) } } },
);
