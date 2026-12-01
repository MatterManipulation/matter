import * as Schema from "effect/Schema";
import { Provider } from "../../one-card-provider/public/index.js";

export { Provider };

import { defineService } from "@matter/sdk";

const title = Schema.String;
/** What each handler started on and ran with, and each call its describer
 * said, in order: code of the quark's that never ran left nothing here. */
const Log = Schema.Struct({
  started: Schema.Array(Schema.String),
  ran: Schema.Array(Schema.String),
  described: Schema.Array(Schema.String),
});

export const Notes = defineService("notes", {
  log: Log,
  add: {
    permission: "edit",
    input: { title, token: Schema.optionalKey(Schema.String.annotate({ writeOnly: true })) },
    output: Schema.String,
    tool: { title: "Add a note", description: "Adds a note titled `title`.", describes: true },
  },
  rename: {
    permission: "edit",
    input: { title },
    output: Schema.String,
    tool: { title: "Rename a note", description: "Renames the open note to `title`." },
  },
  publish: {
    permission: "edit",
    input: { title },
    output: Schema.String,
    tool: {
      title: "Publish a note",
      description: "Asks the person, then publishes the note titled `title`.",
      asks: true,
    },
  },
  share: {
    permission: "share",
    input: { title },
    output: Schema.String,
    tool: { title: "Share a note", description: "Shares the note titled `title`." },
  },
  post: {
    permission: "post",
    output: Schema.String,
    tool: { title: "Post a note", description: "Posts the open note." },
  },
  relay: {
    output: Schema.String,
    tool: { title: "Count a note", description: "Counts the note in Card provider." },
  },
});
