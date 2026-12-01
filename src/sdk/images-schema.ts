import * as Schema from "effect/Schema";
// Not in `images.ts`: the window loads that, and holds no Effect Schema until Effect is a module it shares.
import { RASTER, type RasterType } from "./images.ts";
export const toolImageSchema = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  type: Schema.Literals(Object.keys(RASTER) as [RasterType, ...RasterType[]]),
  made: Schema.optional(Schema.Literal(true)),
});
export type ToolImage = typeof toolImageSchema.Type;
