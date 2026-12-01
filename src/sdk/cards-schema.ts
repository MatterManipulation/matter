import * as Schema from "effect/Schema";
import { fits } from "./cards.ts";

import { toolCallerSchema } from "./tool-caller-schema.ts";

const name = Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(256));

const cardAt = {
  quark: Schema.Struct({ id: name, title: Schema.String.check(Schema.isMaxCodePoints(256)) }),
  view: name,
  title: Schema.optional(
    Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(256)),
  ),
  revision: name,
  caller: toolCallerSchema,
  call: name,
};

export const toolCardSchema = Schema.Union([
  Schema.Struct({
    ...cardAt,
    phase: Schema.Literal("running"),
    data: Schema.optional(
      Schema.Struct({ input: Schema.Json }).check(
        Schema.makeFilter(fits, { message: "Card data over its cap" }),
      ),
    ),
  }),
  Schema.Struct({
    ...cardAt,
    phase: Schema.optionalKey(Schema.Never),
    data: Schema.optional(
      Schema.Struct({ input: Schema.Json, result: Schema.Json }).check(
        Schema.makeFilter(fits, { message: "Card data over its cap" }),
      ),
    ),
  }),
]);
/**
 * A call's card as its record keeps it: whose view, by name and its title
 * then, at which revision, the caller, the call (Matter's ID for it), and
 * the call's input and result. A card drawn while its call runs says `running`
 * and has no result yet; an answered one says no phase. Data past
 * `CARD_DATA_LIMIT` isn't kept: `data` is then absent, and the card says so
 * (`cardShowing`).
 */
export type ToolCard = typeof toolCardSchema.Type;

export const openedWindowSchema = Schema.Struct({
  quark: cardAt.quark,
  computer: Schema.optional(Schema.String.check(Schema.isUUID())),
  at: Schema.optional(
    Schema.Struct({
      view: name,
      params: Schema.Json.check(Schema.makeFilter(fits, { message: "Params over a card's cap" })),
    }),
  ),
});
/** A window an agent's call opened, as the call's row keeps it, for the
 * person to open the same where they are: its quark, the computer it is on
 * by ID where that isn't the conversation's own, and the place it opened at
 * where it had one. */
export type OpenedWindow = typeof openedWindowSchema.Type;
