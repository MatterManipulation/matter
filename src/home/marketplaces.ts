import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { readStored, writeStored } from "./file.ts";

/** A marketplace as the person added it, exactly as written. */
export interface Marketplace {
  url: string;
  ref?: string;
}

const named = Schema.String.check(Schema.isMinLength(1));
/** A marketplace's identity as the home keeps it: its address and optional ref. */
export const marketplaceSchema = Schema.Struct({ url: named, ref: Schema.optional(named) });
export const marketplaceFormat = (item: Marketplace): typeof marketplaceSchema.Type => ({
  url: item.url,
  ...(item.ref === undefined ? {} : { ref: item.ref }),
});
const formatSchema = Schema.Array(marketplaceSchema);
const toFormat = (list: readonly Marketplace[]): typeof formatSchema.Type =>
  list.map(marketplaceFormat);
export const loadMarketplaces = Effect.fn("loadMarketplaces")(function* (home: string) {
  return ((yield* readStored(join(home, "marketplaces.json"), formatSchema)) ?? []).map(
    marketplaceFormat,
  );
});
export const saveMarketplaces = (home: string, list: readonly Marketplace[]) =>
  writeStored(join(home, "marketplaces.json"), formatSchema, toFormat(list));
