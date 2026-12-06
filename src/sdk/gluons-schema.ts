import * as Schema from "effect/Schema";

import { GLUON_LIMITS, gluonKey } from "./gluons.ts";

import { oneLine } from "./one-line.ts";

import { installationSchema, quarkIdSchema, quarkTitleSchema } from "./quark-id.ts";

import { VIEW_NAME } from "./views.ts";

const kind = Schema.String.check(Schema.isPattern(VIEW_NAME));

const id = Schema.String.check(Schema.isMinCodePoints(1)).check(
  Schema.isMaxCodePoints(GLUON_LIMITS.id),
);

const title = oneLine(GLUON_LIMITS.title);

/** A gluon's own fields, each with its limit (`GLUON_LIMITS`, in code
 * points): what every boundary one crosses checks it with, so an item its
 * owner can name is one Matter can find, describe and announce. */
export const gluonFields = {
  id,
  title,
  status: oneLine(GLUON_LIMITS.status),
  query: Schema.String.check(Schema.isMaxCodePoints(GLUON_LIMITS.query)),
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: GLUON_LIMITS.page })),
};

/** A gluon as a holder keeps it: its address, with its owner's title and the
 * item's title when it was added. Matter stamps `quark` whenever a reference
 * comes from its owner; a holder never writes it. Matter shows the owner's
 * title only where it draws a row, and names the owner to agents by its
 * quark's ID (`gluonPointer`), never by this. */
export const gluonRefSchema = Schema.Struct({
  quark: Schema.Struct({
    id: quarkIdSchema,
    installation: installationSchema,
    title: quarkTitleSchema,
  }),
  kind,
  id,
  title,
});

/** The gluons a message, or a tool's answer, carries: each once, at most
 * `GLUON_LIMITS.carried`. */
export const carriedGluonsSchema = Schema.mutable(Schema.Array(gluonRefSchema))
  .check(Schema.isMaxLength(GLUON_LIMITS.carried))
  .check(
    Schema.makeFilter((gluons) => new Set(gluons.map(gluonKey)).size === gluons.length, {
      message: "Each gluon goes once",
    }),
  );

/** One of a quark's own items, as it names it before Matter stamps whose it
 * is: its kind, and what the kind's `find` answers of it (`Gluons.of(kind)`). */
export const gluonItemSchema = Schema.Struct({ kind, id, title });

/** What an owner says of one of its items now: its title, one status line in
 * its own words, whether it needs the person, and the ID of the item of the
 * same kind that supersedes it (`newer`), a newer version or round, which
 * the panel beside a conversation follows. */
const gluonDescriptionSchema = Schema.Struct({
  title,
  status: Schema.optional(gluonFields.status),
  needsYou: Schema.optional(Schema.Boolean),
  newer: Schema.optional(id),
});

export const gluonAnswerSchema = Schema.Union([
  gluonDescriptionSchema,
  Schema.Struct({ gone: Schema.Literal(true) }),
]);

/** One quark's answer to a search, before Matter stamps whose its items are. */
export const gluonFoundSchema = Schema.Struct({
  items: Schema.mutable(Schema.Array(gluonItemSchema)).check(Schema.isMaxLength(GLUON_LIMITS.page)),
  more: Schema.Boolean,
});

// Not in `gluons.ts`: the window loads that, and holds no Effect Schema until Effect is a module it shares.

/** Which item a gluon is: its owner's installation, its kind, and the
 * owner's own ID for it, opaque to everyone else. Matter routes by it, and
 * matches nothing by a title or an ID's shape. */
export const gluonAddressSchema = Schema.Struct({
  quark: Schema.Struct({ id: quarkIdSchema, installation: installationSchema }),
  kind,
  id,
});

export type GluonAddress = typeof gluonAddressSchema.Type;

/** What a search asks one quark: its items matching `query`, or with none
 * its recent or likely ones, at most `limit`. */
export const gluonSearchSchema = Schema.Struct({
  query: Schema.optional(gluonFields.query),
  limit: gluonFields.limit,
});

export type GluonSearch = typeof gluonSearchSchema.Type;

export type GluonDescription = typeof gluonDescriptionSchema.Type;
/** What an owner's `describe` answers of one of its items. */
export type GluonAnswer = typeof gluonAnswerSchema.Type;

export const decodeGluonRef = Schema.decodeUnknownResult(gluonRefSchema, {
  onExcessProperty: "error",
});
