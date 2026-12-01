import * as Schema from "effect/Schema";

import { stripObject } from "./build/strip-object.ts";

import { codedFailureSchema, problemSchema } from "./problems-schema.ts";

import { gitSourceInputSchema } from "./quark-installs.ts";

import { QUARK_PLATFORMS } from "./quark-platforms.ts";

export const marketplacesInputSchema = Schema.Struct({
  marketplace: Schema.optionalKey(Schema.String.check(Schema.isMinCodePoints(1))).annotate({
    description: "A marketplace's url, as listed, for its quarks.",
  }),
  search: Schema.optionalKey(
    Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(200)),
  ).annotate({
    description:
      "Words every quark listed has in its title or description; across all marketplaces unless one is given.",
  }),
  page: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))).annotate({
    description: "Which page of quarks; 1 if omitted.",
  }),
  refresh: Schema.optionalKey(Schema.Boolean).annotate({
    description: "Read the marketplace, or all, again from its host first, as after a push.",
  }),
  quark: Schema.optionalKey(gitSourceInputSchema).annotate({
    description: "A listed quark's `source`, for its page alone: its README and screenshots.",
  }),
});

export const marketplaceAddInputSchema = Schema.Struct({
  url: gitSourceInputSchema.fields.url,
  ref: gitSourceInputSchema.fields.ref,
});

export const marketplaceRemoveInputSchema = Schema.Struct({
  url: Schema.String.check(Schema.isMinCodePoints(1)).annotate({
    description: "The marketplace's url, as matter_marketplaces lists it.",
  }),
});

/** A marketplace as an agent sees it. */
const marketplaceSchema = stripObject(
  Schema.Struct({
    url: Schema.String,
    name: Schema.optional(Schema.String),
    description: Schema.optional(Schema.String),
    official: Schema.Boolean,
    state: Schema.Literals(["unread", "reading", "read", "failed"]),
    problem: Schema.optional(problemSchema),
    quarks: Schema.optional(Schema.Finite),
  }),
);

/** A quark in a marketplace as an agent sees it: `source` is what
 * matter_quark_install takes. */
const listedQuarkSchema = stripObject(
  Schema.Struct({
    marketplace: Schema.String,
    id: Schema.optional(Schema.String),
    title: Schema.optional(Schema.String),
    description: Schema.optional(Schema.String),
    /** The systems it runs on; every one when absent. */
    platforms: Schema.optional(Schema.mutable(Schema.Array(Schema.Literals(QUARK_PLATFORMS)))),
    source: stripObject(
      Schema.Struct({
        url: Schema.String,
        ref: Schema.optional(Schema.String),
        path: Schema.optional(Schema.String),
        list: Schema.optional(
          stripObject(
            Schema.Struct({
              url: Schema.String,
              ref: Schema.optional(Schema.String),
            }),
          ),
        ),
      }),
    ),
    installed: Schema.optional(Schema.Boolean),
    update: Schema.optional(Schema.Boolean),
    /** Written for a newer kit than this Matter's: it can't be installed or updated to. */
    needsNewerMatter: Schema.optional(Schema.Boolean),
    installedFrom: Schema.optional(Schema.String),
    /** Installed from this marketplace, whose last read no longer lists it. */
    gone: Schema.optional(Schema.Boolean),
    problem: Schema.optional(Schema.String),
    /** Which problem, where it has a code. */
    code: Schema.optional(Schema.String),
  }),
);

export const marketplaceReplySchema = Schema.Union([
  stripObject(
    Schema.Struct({
      ok: Schema.Literal(true),
      marketplaces: Schema.mutable(Schema.Array(marketplaceSchema)),
      /** Why the person's list of marketplaces can't be read; Matter's own still is. */
      problem: Schema.optional(problemSchema),
      quarks: Schema.optional(Schema.mutable(Schema.Array(listedQuarkSchema))),
      page: Schema.optional(Schema.Finite),
      pages: Schema.optional(Schema.Finite),
    }),
  ),
  /** A quark's page: its README, and its screenshots as data URLs. */
  stripObject(
    Schema.Struct({
      ok: Schema.Literal(true),
      readme: Schema.optional(Schema.String),
      screenshots: Schema.mutable(Schema.Array(Schema.String)),
    }),
  ),
  stripObject(Schema.Struct({ ok: Schema.Literal(true), added: Schema.String })),
  stripObject(Schema.Struct({ ok: Schema.Literal(true), removed: Schema.String })),
  codedFailureSchema,
]);
export type MarketplaceReply = typeof marketplaceReplySchema.Type;

export type ListedQuark = typeof listedQuarkSchema.Type;
