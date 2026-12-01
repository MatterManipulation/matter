import { CodedError, defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";

/** The site answered, but not with success. */
export class SiteDown extends CodedError<SiteDown>()("SITE_DOWN", {
  fields: { status: Schema.Int },
  message: "The site couldn't complete the check.",
}) {}

/** The site didn't answer: what failed is kept for the log, never shown. */
export class SiteUnreachable extends CodedError<SiteUnreachable>()("SITE_UNREACHABLE", {
  fields: { cause: Schema.Defect() },
  message: "The site didn't answer.",
}) {}

export const Check = Schema.Struct({ at: Schema.String, ok: Schema.Boolean, note: Schema.String });
export type Check = typeof Check.Type;

export const Watch = defineService("watch", {
  // Newest first.
  state: Schema.Struct({ checks: Schema.Array(Check).check(Schema.isMaxLength(50)) }),
  checks: {
    output: Schema.Array(Check),
    tool: {
      title: "Read the latest checks",
      description: "The latest checks, newest first, as `[{at, ok, note}]`.",
      read: true,
    },
  },
  checkNow: {
    output: Check,
    errors: [SiteDown, SiteUnreachable],
    tool: {
      title: "Check the site now",
      description: "Checks now and keeps it; answers `{at, ok, note}`.",
    },
  },
});
