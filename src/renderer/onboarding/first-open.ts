import type { OnboardingStep } from "../../sdk/onboarding.ts";

/** The step after `step` once it ends, by its Next or its Later alike. The
 * agent comes right after the intro's "Your agent needs one sentence.", and
 * the workspace after the agent. */
export function stepAfter(step: OnboardingStep): OnboardingStep {
  switch (step) {
    case "intro":
      return "agent";
    case "agent":
    case "done":
      return "done";
  }
}

/** Matter asks its agent to greet the person and offer a first quark once:
 * when the first open is over, the agent is connected, and it hasn't been
 * asked. Whether the person already wrote to it is the agent's to check. */
export function greetingDue({
  step,
  greeted,
  connected,
}: {
  step: OnboardingStep;
  greeted: boolean;
  connected: boolean;
}): boolean {
  return step === "done" && !greeted && connected;
}
