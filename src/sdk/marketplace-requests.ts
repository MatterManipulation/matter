import type { GitSourceInput } from "./quark-installs.ts";

// What Matter's marketplace tools ask of main, and what main answers. Each
// reply is checked against its schema as it comes back.

/** Quarks listed per page when an agent lists a marketplace's. */
export const MARKETPLACE_PAGE_SIZE = 20;

/** Reading every marketplace from its host takes seconds, at most a few fetches. */
export const MARKETPLACE_READ_MS = 180_000;

/** The person confirms adding a marketplace, however long they take; then it
 * is read in this long.
 * @alias a name of its own for what it times, the same length today */
export const MARKETPLACE_ADD_MS = MARKETPLACE_READ_MS;

/** The person confirms removing a marketplace; then it is forgotten in this long. */
export const MARKETPLACE_REMOVE_MS = 30_000;

export type MarketplacesInput =
  typeof import("./marketplace-requests-schema.ts").marketplacesInputSchema.Type;

export type MarketplaceAddInput =
  typeof import("./marketplace-requests-schema.ts").marketplaceAddInputSchema.Type;

export type MarketplaceRemoveInput =
  typeof import("./marketplace-requests-schema.ts").marketplaceRemoveInputSchema.Type;

export type MarketplaceRequest =
  | ({ action: "list" } & Omit<MarketplacesInput, "quark">)
  | ({ action: "page" } & { source: GitSourceInput; refresh?: boolean })
  | ({ action: "add" } & MarketplaceAddInput)
  | ({ action: "remove" } & MarketplaceRemoveInput);

export type { ListedQuark, MarketplaceReply } from "./marketplace-requests-schema.ts";
