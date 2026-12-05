import { realpath } from "node:fs/promises";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { pendingMigrationRefusal } from "../../home/home-format.ts";
import { isCodedFailure, matterFailure } from "../coded-error.ts";
import { problemText } from "../errors.ts";
import { recover } from "./effects.ts";

class SelectedHomeMissing extends matterFailure<SelectedHomeMissing>()("KIT_UNAVAILABLE", {
  fields: { command: Schema.String },
  unsent: ["command"],
  message: "The chosen Matter folder doesn't exist.",
  guidance: "Ask your agent to check which Matter it is using.",
  agentGuidance: ({ command }) =>
    `Start Matter on the selected home, then use its home/bin/${command}.\nThe selected MATTER_HOME does not exist`,
}) {}

class KitHomeMismatch extends matterFailure<KitHomeMismatch>()("KIT_HOME_MISMATCH", {
  fields: { home: Schema.optionalKey(Schema.String), command: Schema.String },
  unsent: ["command"],
  message: "This command belongs to a different Matter folder.",
  guidance: "Ask your agent to check which Matter it is using.",
  agentGuidance: ({ home, command }) =>
    `A ${command} command works only for the Matter whose home it came from: start Matter on the selected home and use that home's bin/${command}, or unset MATTER_HOME to use this one.\nThis ${command} command belongs to the Matter at ${home}, not the MATTER_HOME you selected`,
}) {}

/** A command run with no installed Matter home beside it. */
export class NeedsHome extends matterFailure<NeedsHome>()("KIT_UNAVAILABLE", {
  fields: { next: Schema.String },
  unsent: ["next"],
  message: "This command needs an installed Matter.",
  guidance: "Ask your agent to check which Matter it is using.",
  agentGuidance: ({ next }) => `${next}\nThis command has no installed Matter home`,
}) {}

/** A coded failure's tool output, when it carries one, as a command prints it. */
const reportText = (detail: unknown) =>
  detail && typeof detail === "object" && "report" in detail && typeof detail.report === "string"
    ? `${detail.report}\n`
    : "";

/** Writes a CLI failure to stderr in the kit's format and marks the process failed. */
export function writeCliFailure(error: unknown) {
  process.stderr.write(
    isCodedFailure(error)
      ? `${error.code}: ${error.message}\n${reportText(error.detail)}${error.agentGuidance ?? error.guidance ?? ""}\n`
      : `${problemText(error)}\n`,
  );
  process.exitCode = 1;
}

/** Refuses a MATTER_HOME other than the home whose kit this command is. */
export const ownHome = Effect.fn("ownHome")(function* (
  home: string | undefined,
  command: "matter" | "matter-quark",
) {
  const selectedHome = process.env.MATTER_HOME;
  const selected =
    selectedHome &&
    (yield* Effect.promise(() => realpath(selectedHome)).pipe(
      recover(() => Effect.fail(new SelectedHomeMissing({ command }))),
    ));
  // Both as the disk spells them: a home typed in another letter case, as
  // Windows takes it, or through a link, is the same folder.
  const own = selected && home ? yield* Effect.promise(() => realpath(home)) : home;
  if (selected && selected !== own) return yield* new KitHomeMismatch({ home, command });
  if (home) {
    const pending = pendingMigrationRefusal(home);
    if (pending) return yield* pending;
  }
});
