import * as Schema from "effect/Schema";
// Not in `confirmations.ts`: the window loads that, and holds no Effect Schema until Effect is a module it shares.
import * as SchemaGetter from "effect/SchemaGetter";

const resolutionSchema = Schema.Struct({
  id: Schema.String.check(Schema.isMinCodePoints(1)),
  decision: Schema.Literals(["confirmed", "cancelled"]),
  /** Confirmed with the request's alternative. */
  alternative: Schema.optional(Schema.Literal(true)),
  /** The decliner's counter-instruction for the agent. */
  note: Schema.optional(Schema.String),
  /** The human-only value unlocking approval; it may be a password. */
  inputValue: Schema.optional(Schema.String),
});
/** Only the dialog's fields cross IPC; absent optional values stay absent. */
export const confirmationResolutionSchema = resolutionSchema.pipe(
  Schema.decodeTo(resolutionSchema, {
    decode: SchemaGetter.transform(({ note, inputValue, alternative, ...answer }) => ({
      ...answer,
      ...(alternative !== undefined ? { alternative } : {}),
      ...(note !== undefined ? { note } : {}),
      ...(inputValue !== undefined ? { inputValue } : {}),
    })),
    encode: SchemaGetter.transform((answer) => answer),
  }),
);
export type ConfirmationResolution = typeof confirmationResolutionSchema.Type;

import { CONFIRMATION_DECISIONS, CONFIRMATION_NOTE_MAX } from "./confirmations.ts";

/**
 * The human-confirmation contract, shared by a quark's backend (which raises a
 * request through `Person.confirm` or `Quark.confirm` and waits for it) and
 * Matter's window (which shows it and answers on its own connection).
 * Main owns the requests waiting, in the order asked; neither MCP nor a quark
 * process can answer one.
 *
 * The rule both obey: FAIL CLOSED. Anything other than an explicit confirm —
 * a decline, a request that ended unanswered, no answerer present — must
 * leave the action untaken.
 */

const bounded = Schema.String.check(Schema.isMaxCodePoints(8000));
/** Words that are there when given: an empty one is refused, never drawn empty. */
const said = bounded.check(Schema.isMinCodePoints(1));

/** One labelled fact shown in the confirmation body. Keep values short: this
 *  is what the user reads to decide, not a report. */
export const confirmationRowSchema = Schema.Struct({
  label: bounded,
  value: bounded,
  /** Draw attention — e.g. a downgrade, or a production environment. */
  warn: Schema.optional(Schema.Boolean),
});

/** What every request shows the person, whatever they type into it. */
const requestFields = {
  /** Modal heading, e.g. "Deploy web-app to production?" */
  title: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(300)),
  /** One sentence naming the consequence. Omit when the title and rows
   *  already say it all — the modal renders no empty line. */
  summary: Schema.optional(bounded),
  rows: Schema.mutable(Schema.Array(confirmationRowSchema)).check(Schema.isMaxLength(50)),
  /** What it reads from, each drawn with its icon: a quark by its ID, or a
   *  connector (`claude/Gmail`). Only on Matter's own cards. */
  reads: Schema.optional(Schema.Array(bounded).check(Schema.isMaxLength(8))),
  /** Style the action as destructive. */
  danger: Schema.optional(Schema.Boolean),
  /** Require the user to type this exact string before the button enables —
   *  the escalation for genuinely dangerous targets. */
  typeToConfirm: Schema.optional(bounded),
  /**
   * Optional labeled prose block rendered under the rows — supporting detail
   * worth reading before deciding (the updater's release notes). Items are
   * reading text, left-aligned; a long list scrolls inside the block, so the
   * dialog stays a gate rather than becoming a report.
   */
  details: Schema.optional(
    Schema.Struct({
      /** Its heading; left out, none is drawn. Given, it says something. */
      label: Schema.optional(said),
      /** `code` bodies keep their layout, in the code font: an exact request
       *  to review. An item with no `title` is its body alone. */
      items: Schema.mutable(
        Schema.Array(
          Schema.Struct({
            title: Schema.optional(said),
            body: bounded,
            code: Schema.optional(Schema.Boolean),
          }),
        ),
      ).check(Schema.isMaxLength(50)),
    }),
  ),
  /** The change it confirms, file by file, drawn as a diff for the person to
   *  read before deciding: what the action will write. Write exactly `after`
   *  once confirmed, over exactly `before`. */
  diffs: Schema.optional(
    Schema.mutable(
      Schema.Array(
        Schema.Struct({
          path: bounded,
          /** null for a file the action makes. */
          before: Schema.NullOr(Schema.String.check(Schema.isMaxCodePoints(65_536))),
          after: Schema.String.check(Schema.isMaxCodePoints(65_536)),
        }),
      ),
    ).check(Schema.isMaxLength(10)),
  ),
  /** Label for the confirming action, e.g. "Deploy". */
  confirmLabel: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(100)),
  /** A second way to confirm, beside it: "Always allow" by "Allow once". The
   *  outcome says it was this one (`alternative`). */
  alternative: Schema.optional(
    Schema.Struct({
      label: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(100)),
    }),
  ),
  /** Label for declining, e.g. "Deny", in place of Decline or Cancel. */
  declineLabel: Schema.optional(
    Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(100)),
  ),
  /** Enter never confirms it, and declining reads first: for what a page or
   *  an agent asks while the person may be typing something else. */
  deliberate: Schema.optional(Schema.Literal(true)),
};

/**
 * A value only the HUMAN can supply, collected in the modal and returned with
 * the approval — a one-time code from an authenticator is the case this exists
 * for. The request cannot proceed without it, and it never travels to the agent.
 */
const typedFields = {
  label: bounded,
  placeholder: Schema.optional(bounded),
  /** Anchored regex source the value must match, e.g. `^\\d{6}$`. */
  pattern: Schema.optional(Schema.String.check(Schema.isMaxCodePoints(200))),
};

/** What a quark asks the person: everything the dialog shows of it, as main
 * reads it from a quark's process. */
export const confirmationInputSchema = Schema.Struct({
  ...requestFields,
  input: Schema.optional(
    Schema.Struct({
      ...typedFields,
      source: Schema.optional(
        Schema.Struct({
          label: bounded,
          url: bounded.check(
            Schema.makeFilter((value) => {
              if (!URL.canParse(value)) return false;
              const url = new URL(value);
              return url.protocol === "https:" && !url.username && !url.password;
            }),
          ),
        }),
      ),
      /** Mask the field and keep it out of autofill — a password, not a code
       *  the user reads off a device. A secret's request takes no note. */
      secret: Schema.optional(Schema.Literal(true)),
    }),
  ),
});

/** An outcome as it crosses back into a quark's process, which reads it again. */
export const confirmationOutcomeSchema = Schema.Struct({
  decision: Schema.Literals(CONFIRMATION_DECISIONS),
  /** The person confirmed with the request's `alternative`. */
  alternative: Schema.optionalKey(Schema.Literal(true)),
  note: Schema.optionalKey(Schema.String.check(Schema.isMaxCodePoints(CONFIRMATION_NOTE_MAX))),
  /** Typed into the request's `input` with an approval, for the bridge alone:
   * the agent never sees it. */
  inputValue: Schema.optionalKey(Schema.String),
});
/**
 * What a raised confirmation resolves to: the decision, plus the note a
 * declining user may attach for the agent — their own words on what to do
 * instead, relayed verbatim in the tool's refusal. Only a human decline can
 * carry one: timeout and busy were never answered, and an approval needs no
 * counter-instruction.
 */
export type ConfirmationOutcome = typeof confirmationOutcomeSchema.Type;
