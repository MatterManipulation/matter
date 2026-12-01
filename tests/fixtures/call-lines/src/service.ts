import { CodedError, defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";

export class NoSuchCard extends CodedError<NoSuchCard>()("NO_SUCH_CARD", {
  fields: { card: Schema.String },
  message: ({ card }) => `There is no card ${card}.`,
}) {}

const Card = Schema.Struct({ id: Schema.String, title: Schema.String, column: Schema.String });
const id = Schema.String.annotate({ description: "The card's id, as read_board lists it." });

export const Board = defineService("board", {
  state: Schema.Struct({ cards: Schema.Array(Card) }),
  read: {
    output: Schema.Array(Card),
    tool: {
      title: "Read the board",
      description: "Every card as `[{id, title, column}]`.",
      read: true,
    },
  },
  move: {
    input: { card: id, to: Schema.String },
    errors: [NoSuchCard],
    permission: "arrange",
    tool: {
      title: "Move a card",
      description: "Moves card `card` to column `to`.",
      describes: true,
    },
  },
  rename: {
    input: {
      card: Schema.optionalKey(id),
      title: Schema.String,
      // A claim in the input must never supply Matter's stamp.
      ownAgent: Schema.optionalKey(Schema.String),
    },
    errors: [NoSuchCard],
    tool: {
      title: "Rename a card",
      description: "Renames `card`, or the asking agent's own card when omitted.",
      describes: true,
    },
  },
  clear: {
    tool: { title: "Clear the board", description: "Takes every card off the board." },
  },
  openAgent: { input: { card: id } },
});
