import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { readStored, writeStored } from "./file.ts";
import type { HomeFiles } from "./home-files.ts";

const FILE = "marketplaces.json";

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
export const loadMarketplaces = Effect.fn("loadMarketplaces")(function* (
  home: string,
  files?: HomeFiles["Service"],
) {
  const stored = yield* files
    ? files.read(FILE, formatSchema)
    : readStored(join(home, FILE), formatSchema);
  return (stored ?? []).map(marketplaceFormat);
});
export const saveMarketplaces = (
  home: string,
  list: readonly Marketplace[],
  files?: HomeFiles["Service"],
) =>
  files
    ? files.write(FILE, formatSchema, toFormat(list))
    : writeStored(join(home, FILE), formatSchema, toFormat(list));
