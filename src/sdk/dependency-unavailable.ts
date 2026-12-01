import * as Schema from "effect/Schema";
import { matterFailure } from "./coded-error.ts";
import { MATTER_TOOLS } from "./matter-names.ts";
/** `connecting` while the provider starts, again too; `unavailable` when it
 * is absent, stopped, failed, doesn't offer the version and shape it was
 * built for, or its binding failed to connect for this run. */
export type DependencyConnection = "connecting" | "connected" | "unavailable";

// `DEPENDENCY_UNAVAILABLE` is the code every call through a `quark.uses`
// handle fails with while its provider isn't connected: `detail.provider`
// names it, and `detail.state` says whether to wait (`connecting`) or read
// why it doesn't run (`unavailable`). `detail.mayHaveRun` is false only if
// never sent.

/** Why Matter doesn't bind a running provider for this run: it doesn't offer
 * the version and shape the consumer was built for. The message names which
 * quark to update; the agent's guidance, what each offers. */
export interface DependencyRefusal {
  message: string;
  agentGuidance: string;
}

// Matter's own processes refuse a call through a provider's handle with this:
// no entry of the kit exports it, so a quark never imports it.

/** A provider as its refusals name it: by its ID for agents (`detail.provider`),
 * and by its title, which the person knows it by and only an installed quark
 * has. */
export interface ProviderName {
  readonly id: string;
  /** Absent while it isn't installed; read as the refusal is made, so a live
   * view names it as it is now. */
  readonly title?: string | undefined;
}

/** What a provider that isn't connected says, from what Matter knows of it:
 * its ID, its title (`title`, which only an installed quark has) and why
 * Matter doesn't bind it (`refusal`, with the agent's step, `refusalStep`). */
function said({
  provider,
  state,
  mayHaveRun,
  title,
  refusal,
  refusalStep,
}: {
  readonly provider: string;
  readonly state: "connecting" | "unavailable";
  readonly mayHaveRun: boolean;
  readonly title?: string;
  readonly refusal?: string;
  readonly refusalStep?: string;
}): { message: string; guidance?: string; agentGuidance?: string } {
  const outcome = mayHaveRun ? "Check the call's outcome before retrying. " : "";
  if (state === "connecting")
    return {
      message: `${title ?? `The ${provider} quark`} is still starting`,
      guidance: `${outcome}Try again once it's ready.`,
    };
  if (refusal !== undefined)
    return {
      message: refusal,
      ...(outcome ? { guidance: outcome.trim() } : {}),
      ...(refusalStep === undefined ? {} : { agentGuidance: refusalStep }),
    };
  if (title === undefined)
    return {
      message: `The ${provider} quark isn't installed`,
      ...(outcome ? { guidance: outcome.trim() } : {}),
      agentGuidance: `${outcome}No installed quark is ${provider}: ${MATTER_TOOLS.quarks} lists those that are.`,
    };
  // It may be off or failed: Settings → Quarks says which.
  return {
    message: `${title} isn't running`,
    guidance: `${outcome}Settings → Quarks says why.`,
    agentGuidance: `${outcome}${MATTER_TOOLS.quarks}({ quark: "${provider}" }) says why. Only the person can turn a quark on, in Settings → Quarks.`,
  };
}

/** A call through a provider's handle that Matter's own processes refuse:
 * its detail is the three fields the contract names (`provider`, `state`,
 * `mayHaveRun`), and the rest makes its words. */
class ProviderUnavailable extends matterFailure<ProviderUnavailable>()("DEPENDENCY_UNAVAILABLE", {
  fields: {
    provider: Schema.String,
    state: Schema.Literals(["connecting", "unavailable"]),
    mayHaveRun: Schema.Boolean,
    title: Schema.optionalKey(Schema.String),
    refusal: Schema.optionalKey(Schema.String),
    refusalStep: Schema.optionalKey(Schema.String),
  },
  unsent: ["title", "refusal", "refusalStep"],
  message: (fields) => said(fields).message,
  guidance: (fields) => said(fields).guidance,
  agentGuidance: (fields) => said(fields).agentGuidance,
}) {}

export const dependencyUnavailable = (
  provider: ProviderName,
  state: Exclude<DependencyConnection, "connected">,
  mayHaveRun: boolean,
  refused?: DependencyRefusal,
) =>
  new ProviderUnavailable({
    provider: provider.id,
    state,
    mayHaveRun,
    title: provider.title,
    refusal: refused?.message,
    refusalStep: refused?.agentGuidance,
  });
