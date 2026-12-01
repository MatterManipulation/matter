import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { matterFailure } from "../sdk/coded-error.ts";
import { ComputerIconSchema } from "../sdk/computer-icons.ts";
import { COMPUTER_NAME_MAX } from "./computer.ts";
import { text } from "./file.ts";
import { Home } from "./home.ts";
import { HomeFiles, opened } from "./home-files.ts";

const FILE = "computers.json";

/** An `https:` origin as a pairing link names it: a scheme, a host and a
 * port, nothing more. */
const isOrigin = (value: string) => {
  try {
    const url = new URL(value);
    return url.origin === value && url.protocol === "https:";
  } catch {
    return false;
  }
};

/** One computer this one reaches: who it said it is once this one paired
 * with it, its icon as it last said it (none when it named no icon kind this
 * Matter knows), the origin it paired at, and this computer's session there, the
 * token of the device it paired as. The session is a key to that computer,
 * in a file of 0600 as every file of the home: what runs as the person can
 * read it, a device paired here through the disk's route included. Matter
 * never sends it to a page or puts it in a snapshot or a failure's words.
 * `off` marks one the person turned off here: nothing asks it until it is on
 * again, and it stays paired; a record without it is on. */
export const reachedSchema = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  name: text(COMPUTER_NAME_MAX),
  icon: Schema.optionalKey(ComputerIconSchema),
  origin: Schema.String.check(Schema.isMaxCodePoints(2048), Schema.makeFilter(isOrigin)),
  session: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/)),
  off: Schema.optional(Schema.Literal(true)),
});
export type ReachedRecord = typeof reachedSchema.Type;
const formatSchema = Schema.Struct({ computers: Schema.Array(reachedSchema) });

/** `computers.json` couldn't be read as Matter started: no computer is
 * listed, reached or added, and none is saved over it. */
export class ComputersUnreadable extends matterFailure<ComputersUnreadable>()(
  "COMPUTERS_UNREADABLE",
  {
    fields: { home: Schema.String },
    message: "Matter can't read the list of computers it reaches, so it reaches none.",
    guidance:
      "Quit Matter, delete computers.json from Matter's folder, then add your computers again.",
    agentGuidance: ({ home }) =>
      `computers.json, in ${home}, can only be edited or restored with Matter stopped: tell the person.`,
  },
) {}

/** The computers the home holds, as Matter opens: a missing file is none, and
 * one that can't be read is none, with the refusal every change meets. */
export const openComputers = Effect.flatMap(Home, ({ path }) =>
  opened(FILE, formatSchema, { computers: [] }, () => new ComputersUnreadable({ home: path })),
);

/** Writes the computers whole, in the file's lane: made 0600, as every new file of the home. */
export const writeComputers = (computers: readonly ReachedRecord[]) =>
  HomeFiles.use((files) => files.write(FILE, formatSchema, { computers }));
