import * as Schema from "effect/Schema";
import type { InstalledQuark } from "../home/registry.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import type { QuarkDescriptor } from "../sdk/contracts.ts";
import { ABORTED, type WireFailure } from "../sdk/errors.ts";
import { GLUON_SEARCH_SUPERSEDED } from "../sdk/gluons.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import type { QuarkPhase } from "./quark-slot.ts";

// The host's refusals, in the words each caller reads: a class a sentence.
// One that names a quark sends its ID and status (`quark`, `status`), which
// an agent reads; its title is in the sentence, and stays there.

/** How a quark that's off comes on: the person's step, and the agent's,
 * which is never a retry: they turn it on, asked on Matter's card at most. */
const turnOn = {
  guidance: ({ title }: { title: string }) =>
    `It can be turned on in Settings → Quarks → ${title}.`,
  agentGuidance: () =>
    `Don't retry: turning it on is the person's. Ask with ${MATTER_TOOLS.quarkSwitch} only if your work needs it.`,
};

/** Which quark a refusal is about, as it stands. */
const AT = { quark: Schema.String, status: Schema.String, title: Schema.String };

/** Why the host takes no call now: it stops. */
class HostStopping extends matterFailure<HostStopping>()("QUARK_NOT_RUNNING", {
  fields: { quark: Schema.optionalKey(Schema.String), status: Schema.optionalKey(Schema.String) },
  message: "Matter's quarks are stopping.",
  guidance: "Try again once they run.",
  agentGuidance: `Check ${MATTER_TOOLS.quarks} before calling again.`,
}) {}
export const hostStopping = () => new HostStopping();

class QuarkStarting extends matterFailure<QuarkStarting>()("QUARKS_STARTING", {
  fields: AT,
  unsent: ["title"],
  message: ({ title }) => `${title} is starting.`,
  guidance: "Try again once it is ready.",
}) {}
class QuarkOff extends matterFailure<QuarkOff>()("QUARK_NOT_RUNNING", {
  fields: AT,
  unsent: ["title"],
  message: ({ title }) => `${title} is turned off.`,
  ...turnOn,
}) {}
/** `reason`: why its package can't be used; `step`, what its rebuild says to
 * do: it builds again by itself, its failed rebuild's own step, or none. */
class QuarkUnavailable extends matterFailure<QuarkUnavailable>()("QUARK_NOT_RUNNING", {
  fields: {
    ...AT,
    log: Schema.String,
    reason: Schema.optionalKey(Schema.String),
    rebuilding: Schema.Boolean,
    step: Schema.optionalKey(Schema.String),
  },
  unsent: ["title", "reason", "rebuilding", "step"],
  message: ({ title }) => `${title} can't run.`,
  guidance: ({ rebuilding }) =>
    rebuilding ? "Wait for Matter to finish rebuilding it." : "Ask your agent to repair the quark.",
  agentGuidance: ({ title, reason, rebuilding, step }) =>
    `${
      rebuilding
        ? "Matter is building it again by itself: try again once it runs, and install nothing."
        : (step ??
          `Fix it in its source and install it again; ${MATTER_TOOLS.quarks}({ quark }) says where it came from.`)
    }\n${title} can't run: ${reason ?? "its package can't be used"}`,
}) {}
/** A failed quark whose start ended with a coded failure: what to do, in its
 * own words (`said`, `step`, `agentStep`). An agent reads that failure's
 * code as `cause`, the name a failure otherwise keeps for what it wraps. */
class QuarkFailedWith extends matterFailure<QuarkFailedWith>()("QUARK_NOT_RUNNING", {
  fields: {
    ...AT,
    log: Schema.String,
    startCode: Schema.String,
    said: Schema.String,
    step: Schema.optionalKey(Schema.String),
    agentStep: Schema.optionalKey(Schema.String),
  },
  message: ({ title, said }) => `${title} isn't running: ${said}`,
  guidance: ({ step }) => step,
  agentGuidance: ({ agentStep }) => agentStep,
}) {
  override get detail() {
    return { quark: this.quark, status: this.status, log: this.log, cause: this.startCode };
  }
}
/** `reason`: what its start or its process said, where it said anything. */
class QuarkFailed extends matterFailure<QuarkFailed>()("QUARK_NOT_RUNNING", {
  fields: { ...AT, log: Schema.String, reason: Schema.optionalKey(Schema.String) },
  unsent: ["title", "reason"],
  message: ({ title }) => `${title} isn't running.`,
  guidance: ({ title }) =>
    `The person can start it again with Start again, on its page in Settings → Quarks → ${title}. If it fails again, its package needs a fix; its log has what happened.`,
  agentGuidance: ({ title, reason }) =>
    `Start it again with ${MATTER_TOOLS.quarkRestart}. If it fails again, its package needs a fix; its log has what happened.\n${title} isn't running${reason ? `: ${reason}` : "."}`,
}) {}
class QuarkNotReady extends matterFailure<QuarkNotReady>()("QUARK_NOT_RUNNING", {
  fields: AT,
  unsent: ["title"],
  message: ({ title, status }) => `${title} is ${status}.`,
  guidance: "Try again in a moment.",
}) {}

// A quark a change of the running set stops, by what takes its place.
class QuarkBeingRemoved extends matterFailure<QuarkBeingRemoved>()("QUARK_NOT_RUNNING", {
  fields: AT,
  unsent: ["title"],
  message: ({ title }) => `${title} is being removed.`,
  guidance: "Install it again to use it.",
  agentGuidance: "Don't retry; only the person can install it again.",
}) {}
class QuarkBeingTurnedOff extends matterFailure<QuarkBeingTurnedOff>()("QUARK_NOT_RUNNING", {
  fields: AT,
  unsent: ["title"],
  message: ({ title }) => `${title} is being turned off.`,
  ...turnOn,
}) {}
/** `reason`: why what takes its place can't run. */
class QuarkReplacedByBroken extends matterFailure<QuarkReplacedByBroken>()("QUARK_NOT_RUNNING", {
  fields: { ...AT, reason: Schema.String },
  unsent: ["title", "reason"],
  message: ({ title }) => `${title} can't run.`,
  guidance: "Fix its source and install it again.",
  agentGuidance: ({ title, reason }) =>
    `Fix its source and install it again.\n${title} can't run: ${reason}`,
}) {}
class QuarkRestarting extends matterFailure<QuarkRestarting>()("QUARKS_STARTING", {
  fields: AT,
  unsent: ["title"],
  message: ({ title }) => `${title} is restarting.`,
  guidance: "Try again once it is ready.",
}) {}

/** Why `quark`, which isn't ready, takes no call: by its status, the change
 * that stops it (`phase.next`) or the host's own stop, and its start's coded
 * failure (`phase.cause`) in its own words when it failed with one. */
export function notRunning(
  quark: QuarkDescriptor,
  log: string,
  phase: QuarkPhase,
  hostStops: boolean,
) {
  const { title, id } = quark.manifest;
  const at = { quark: id, status: quark.status, title };
  const cause = phase.kind === "failed" ? phase.cause : undefined;
  if (quark.status === "starting") return new QuarkStarting(at);
  if (quark.status === "stopping") {
    const change = phase.kind === "stopping" || phase.kind === "off" ? phase.next : undefined;
    if (hostStops || !change) return new HostStopping({ quark: id, status: quark.status });
    return stoppingFor(at, change.quark);
  }
  if (quark.status === "disabled") return new QuarkOff(at);
  if (quark.status === "unavailable")
    return new QuarkUnavailable({
      ...at,
      log,
      reason: quark.error,
      rebuilding: !!quark.rebuild && !quark.rebuild.failed,
      step: quark.rebuild?.failed?.guidance,
    });
  if (quark.status === "failed" && cause) return failedWith(at, log, cause);
  if (quark.status === "failed") return new QuarkFailed({ ...at, log, reason: quark.error });
  return new QuarkNotReady(at);
}

/** What follows a quark's stop: it runs again (a restart or an update), it
 * is removed, turned off or replaced by what can't run, or Matter stops its
 * quarks (`quarks`). `next` is what a change of the running set puts in its
 * place; none, the host's own stop, which says itself whether its quarks
 * start again (`QuarkHost.stop`'s `follows`, `again` from its restart). */
export type StopFollows = "again" | "removed" | "off" | "broken" | "quarks";
export const followsStop = (
  next: { readonly quark: InstalledQuark | undefined } | undefined,
): StopFollows =>
  !next
    ? "quarks"
    : !next.quark
      ? "removed"
      : !next.quark.enabled
        ? "off"
        : next.quark.error
          ? "broken"
          : "again";

/** A quark a change of the running set stops, by what takes its place. */
function stoppingFor(
  at: { quark: string; status: string; title: string },
  next: InstalledQuark | undefined,
) {
  const follows = followsStop({ quark: next });
  if (follows === "removed") return new QuarkBeingRemoved(at);
  if (follows === "off") return new QuarkBeingTurnedOff(at);
  if (follows === "broken") return new QuarkReplacedByBroken({ ...at, reason: next?.error ?? "" });
  return new QuarkRestarting(at);
}

/** A failed quark whose start ended with a coded failure: what to do, in its own words. */
const failedWith = (
  at: { quark: string; status: string; title: string },
  log: string,
  cause: WireFailure & { code: string },
) =>
  new QuarkFailedWith({
    ...at,
    log,
    startCode: cause.code,
    said: cause.message,
    step: cause.guidance || undefined,
    agentStep: cause.agentGuidance || undefined,
  });

/** A quark that is ready by its status but between processes now. */
class QuarkStartingAgain extends matterFailure<QuarkStartingAgain>()("QUARKS_STARTING", {
  // Surely not run, and it can go once it runs again (`notNow`).
  fields: { ...AT, notNow: Schema.Literal(true) },
  unsent: ["title"],
  message: ({ title }) => `${title} is restarting.`,
  guidance: "Try again once it is ready.",
}) {}
export const startingAgain = (quark: QuarkDescriptor) =>
  new QuarkStartingAgain({
    quark: quark.manifest.id,
    status: quark.status,
    title: quark.manifest.title,
    notNow: true,
  });

/** No quark of that ID is installed: `running`, the ones that have operations. */
class UnknownQuark extends matterFailure<UnknownQuark>()("UNKNOWN_QUARK", {
  fields: { quark: Schema.String, running: Schema.Array(Schema.String) },
  unsent: ["quark", "running"],
  message: "That quark isn't installed.",
  agentGuidance: ({ quark, running }) =>
    `${
      running.length
        ? `Use one of the running quarks with operations: ${running.join(", ")}.`
        : "No running quark has operations."
    }\nNo quark ${quark} is installed.`,
}) {}
export const unknownQuark = (quarkId: string, quarks: readonly QuarkDescriptor[]) =>
  new UnknownQuark({
    quark: quarkId,
    running: quarks
      .filter((entry) => entry.status === "ready" && entry.manifest.operations.length)
      .map((entry) => entry.manifest.id),
  });

/** What a window bound to an earlier run asks, once its quark started again. */
class StartedAgainSince extends matterFailure<StartedAgainSince>()("QUARK_NOT_RUNNING", {
  // Surely not run: the run the page names now takes it (`notNow`).
  fields: { quark: Schema.String, title: Schema.String, notNow: Schema.Literal(true) },
  unsent: ["title"],
  message: ({ title }) => `${title} has started again since.`,
  guidance: "Try again.",
}) {}
export const startedAgainSince = (quarkId: string, title: string) =>
  new StartedAgainSince({ quark: quarkId, title, notNow: true });

/** A call chosen for one installation, whose quark changed before it was sent. */
class QuarkChangedMeanwhile extends matterFailure<QuarkChangedMeanwhile>()("QUARK_CHANGED", {
  fields: { title: Schema.String },
  unsent: ["title"],
  message: ({ title }) => `${title} was removed, installed again or updated meanwhile.`,
  guidance: "Nothing was sent to it. Check the quark again before trying again.",
  agentGuidance: `Nothing was sent to it. Check ${MATTER_TOOLS.quarks} before calling again.`,
}) {}
export const quarkChanged = (title: string) => new QuarkChangedMeanwhile({ title });

/** The refusal of what asks under an allowed action the person hasn't
 * allowed, as the host names it: `action` is the action's title, `quark` the
 * quark's (a quark raises the kit's `PermissionOff`, by the action's ID). */
class NamedPermissionOff extends matterFailure<NamedPermissionOff>()("PERMISSION_OFF", {
  fields: { action: Schema.String, quark: Schema.String },
  unsent: ["action", "quark"],
  message: ({ action, quark }) => `“${action}” isn't allowed for ${quark}.`,
  guidance: "Turn on that allowed action in Settings → Allowed actions.",
  agentGuidance:
    "Only the person can turn that allowed action on, in Settings → Allowed actions. Don't retry; tell them what you wanted to do.",
}) {}
export const permissionOff = (quark: Pick<InstalledQuark, "manifest">, permission: string) =>
  new NamedPermissionOff(offNames(quark, permission));

/** What the person reads an allowed action and its quark as. */
const offNames = (quark: Pick<InstalledQuark, "manifest">, permission: string) => ({
  action: quark.manifest.permissions?.find((entry) => entry.id === permission)?.title ?? permission,
  quark: quark.manifest.title,
});

/** The refusal of what asks under an allowed action the person turned off
 * or kept off (`false` in `permissions.json`): no card asks for it again.
 * Its words are what the person reads where the call shows once they kept
 * it off. */
class KeptOff extends matterFailure<KeptOff>()("PERMISSION_OFF", {
  fields: { action: Schema.String, quark: Schema.String },
  unsent: ["action", "quark"],
  message: ({ action, quark }) =>
    `“${action}” stays off for ${quark}, and agents can't ask for it again.`,
  guidance: "You can turn it on in Settings → Allowed actions.",
  agentGuidance: ({ action }) =>
    `The person kept "${action}" off. Don't ask again: only they turn it on.`,
}) {}
export const keptOff = (quark: Pick<InstalledQuark, "manifest">, permission: string) =>
  new KeptOff(offNames(quark, permission));

/** The card that asked to turn an allowed action on closed with no answer:
 * it is still undecided, so a later call may ask again. */
class PermissionUnanswered extends matterFailure<PermissionUnanswered>()("PERMISSION_OFF", {
  fields: { action: Schema.String, quark: Schema.String },
  unsent: ["action", "quark"],
  message: ({ action, quark }) =>
    `No answer: “${action}” is still off for ${quark}, and nothing ran.`,
  agentGuidance:
    "Nobody answered, so it is still off and nothing ran. Say what you need and wait for the person.",
}) {}
export const permissionUnanswered = (quark: Pick<InstalledQuark, "manifest">, permission: string) =>
  new PermissionUnanswered(offNames(quark, permission));

/** The person turned the action on or off in Settings while a call waited
 * on Matter's card for it: the call ends without running. */
class PermissionChanged extends matterFailure<PermissionChanged>()("PERMISSION_CHANGED", {
  fields: { action: Schema.String, quark: Schema.String },
  unsent: ["action", "quark"],
  message: ({ action, quark }) =>
    `“${action}” was changed in Settings for ${quark} while this waited, so it didn't run.`,
  agentGuidance: ({ action }) =>
    `The person changed "${action}" in Settings while you waited. Call again if you still need it.`,
}) {}
export const permissionChanged = (quark: Pick<InstalledQuark, "manifest">, permission: string) =>
  new PermissionChanged(offNames(quark, permission));

/** A card already asks to turn this allowed action on, for an earlier call. */
class PermissionAsked extends matterFailure<PermissionAsked>()("PERMISSION_ASKED", {
  fields: { action: Schema.String, quark: Schema.String },
  unsent: ["action", "quark"],
  message: ({ action, quark }) => `Matter is already asking to turn on “${action}” for ${quark}.`,
  guidance: "Answer that card first.",
  agentGuidance:
    "A card already asks the person to turn it on, for an earlier call, and nothing of this one ran. Wait for that call's answer; once it is on, make this call again.",
}) {}
export const permissionAsked = (quark: Pick<InstalledQuark, "manifest">, permission: string) =>
  new PermissionAsked(offNames(quark, permission));

/** The agent behind a call stopped being the one the card was raised for, or
 * the person changed how it works, before their yes: nothing was turned on. */
class AskerChanged extends matterFailure<AskerChanged>()("AGENT_CHANGED", {
  message: "The agent changed before you answered, so nothing turned on or ran.",
  agentGuidance:
    "Your conversation or its mode changed while the person was asked: nothing was turned on and nothing ran. Make the call again if you still need it.",
}) {}
export const askerChanged = () => new AskerChanged();

/** A quark didn't stop, so the quarks can't start again. */
export const HELD = {
  message: "A quark didn't stop, so quarks can't start again.",
  guidance: "Restart Matter.",
};
class StillHeld extends matterFailure<StillHeld>()("PROCESS_STOP_FAILED", {
  ...HELD,
  fields: { description: Schema.String },
  unsent: ["description"],
}) {}
export const stillHeld = (description: string) => new StillHeld({ description });

/** A search a newer one of the same quark replaced. */
class SearchSuperseded extends matterFailure<SearchSuperseded>()(GLUON_SEARCH_SUPERSEDED, {
  fields: { title: Schema.String },
  unsent: ["title"],
  message: ({ title }) => `A newer search of ${title} replaced this one.`,
  // The newer one may be someone else's, the person's picker say: its answer isn't the caller's.
  guidance: "Search again.",
}) {}
export const searchSuperseded = (title: string) => new SearchSuperseded({ title });
/** A search its caller stopped. */
class SearchAborted extends matterFailure<SearchAborted>()(ABORTED, {
  message: "The search was stopped.",
}) {}
export const searchAborted = () => new SearchAborted();
/** A search while Matter's quarks stop. */
class SearchStopped extends matterFailure<SearchStopped>()("QUARK_NOT_RUNNING", {
  message: "Matter's quarks are stopping.",
  guidance: "Search again once they run.",
}) {}
export const searchStopped = () => new SearchStopped();
