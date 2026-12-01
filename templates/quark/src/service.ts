import { CodedError, defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";

export class ItemGone extends CodedError<ItemGone>()("ITEM_GONE", {
  message: "This item is no longer in the list.",
}) {}

/** What a person or an agent may call an item: something besides spaces, and
 * at most 200 characters, each emoji one. The input refuses anything else, so
 * the handler's trimmed title always fits the list's own schema. */
export const Title = Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxCodePoints(200));
/** One item: its own id, what it says, whether it's done, and when it was added. */
export const Item = Schema.Struct({
  id: Schema.String,
  title: Title,
  done: Schema.Boolean,
  at: Schema.String,
});
export type Item = typeof Item.Type;

/** The list: its items, newest first, which the window and agents change
 * through the same methods. */
export const List = defineService("list", {
  state: Schema.Struct({ items: Schema.Array(Item) }),
  items: {
    output: Schema.Array(Item),
    tool: {
      title: "Read the list",
      description: "Every item, newest first, as `[{id, title, done, at}]`.",
      read: true,
    },
  },
  add: {
    input: { title: Title },
    output: Item,
    tool: {
      title: "Add an item",
      description: "Adds `title` to the top of the list, and answers with the item.",
    },
  },
  toggle: {
    input: { id: Schema.String },
    errors: [ItemGone],
    tool: {
      title: "Tick off an item",
      description: "Marks item `id` done, or not done again if it was.",
    },
  },
  remove: {
    input: { id: Schema.String },
    errors: [ItemGone],
    tool: {
      title: "Remove an item",
      description: "Removes item `id` from the list for good.",
      destructive: true,
    },
  },
});
