import * as Schema from "effect/Schema";
import { matterFailure } from "../sdk/coded-error.ts";

const words = {
  words: Schema.String,
  report: Schema.optionalKey(Schema.String),
  cause: Schema.Defect(),
};
export class SelectionEnded extends matterFailure<SelectionEnded>()("AGENT_ENDED", {
  message: "The agent is closing.",
}) {}
export class SelectionNotSaved extends matterFailure<SelectionNotSaved>()(
  "AGENT_ENGINE_NOT_SAVED",
  {
    fields: words,
    unsent: ["words"],
    message: ({ words }) => words,
    guidance: "Choose again.",
  },
) {}
export class SelectionRefused extends matterFailure<SelectionRefused>()("AGENT_ENGINE_REFUSED", {
  fields: words,
  unsent: ["words"],
  message: ({ words }) => words,
  guidance: "Choose again.",
}) {}
export class OptionsClosed extends matterFailure<OptionsClosed>()("AGENTS_UNAVAILABLE", {
  message: "Matter's agents are closing.",
}) {}
/** Why an engine's choices can't be read yet: what the person does first. */
export class OptionsNeedSetup extends matterFailure<OptionsNeedSetup>()(
  "ENGINE_OPTIONS_NEED_SETUP",
  {
    fields: { ...words, needs: Schema.Literals(["install", "signIn"]) },
    unsent: ["words", "needs"],
    message: ({ words }) => words,
  },
) {
  get guidance() {
    return this.needs === "install"
      ? "Install it in Settings → Providers."
      : "Sign in to it in Settings → Providers.";
  }
}
/** A listing of engines asked for the choices of one that downloads what it
 * needs as it is first used, and hasn't been: listing never downloads it. */
export class OptionsUntilUsed extends matterFailure<OptionsUntilUsed>()(
  "ENGINE_OPTIONS_UNTIL_USED",
  {
    fields: words,
    unsent: ["words"],
    message: ({ words }) => words,
    agentGuidance: ({ words }) =>
      `${words} The person's message in a conversation on it, a helper or a quick answer on it downloads what it needs, and reads them.`,
  },
) {}
/** A use's read of an engine's choices found what it needs before its first
 * use couldn't be readied (a download): its own words and advice, and a read
 * again tries again at once. */
export class OptionsNotReadied extends matterFailure<OptionsNotReadied>()(
  "ENGINE_OPTIONS_NOT_READIED",
  {
    fields: { ...words, advice: Schema.optionalKey(Schema.String) },
    unsent: ["words", "advice"],
    message: ({ words }) => words,
    guidance: ({ advice }) => advice,
  },
) {}
export class OptionsFailed extends matterFailure<OptionsFailed>()("ENGINE_OPTIONS_FAILED", {
  fields: {
    ...words,
    recovery: Schema.Union([
      Schema.Struct({
        kind: Schema.Literal("retry"),
        delay: Schema.Number,
        retryAt: Schema.Number,
      }),
      Schema.Struct({ kind: Schema.Literal("update"), advice: Schema.String }),
    ]),
  },
  unsent: ["words", "recovery"],
  message: ({ words }) => words,
}) {
  get guidance() {
    if (this.recovery.kind === "update") return undefined;
    return this.recovery.delay < 60_000
      ? "Try again in a minute."
      : `Try again in ${Math.ceil(this.recovery.delay / 60_000)} minutes.`;
  }
  get agentGuidance() {
    if (this.recovery.kind === "update") return this.recovery.advice;
    return `Read them again after ${new Date(this.recovery.retryAt).toISOString()}: until then the same failure answers. Nothing reads them again by itself.`;
  }
}
/** The engine binary is older than the minimum version its driver runs. */
export class OptionsTooOld extends matterFailure<OptionsTooOld>()("ENGINE_TOO_OLD", {
  fields: {
    ...words,
    advice: Schema.optionalKey(Schema.String),
  },
  unsent: ["words", "advice"],
  message: ({ words }) => words,
  guidance: ({ advice }) => advice,
}) {}
export class InstallFailed extends matterFailure<InstallFailed>()("ENGINE_INSTALL_FAILED", {
  fields: words,
  unsent: ["words"],
  message: ({ words }) => words,
}) {}
/** A code pasted into a sign-in that isn't one its page shows: nothing was typed. */
export class SignInCodeRefused extends matterFailure<SignInCodeRefused>()("SIGN_IN_CODE_REFUSED", {
  message: "That isn't the code from the sign-in page.",
  guidance: "Copy the code the page shows, then paste it here.",
}) {}
