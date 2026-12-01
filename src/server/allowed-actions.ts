import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Permissions } from "../home/permissions.ts";
import { type InstalledQuark, QuarkChangedError } from "../home/registry.ts";
import { QuarkStates } from "../quark-host/quark-states.ts";
import type { CodedFailure } from "../sdk/coded-error.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import type { QuarkDescriptor } from "../sdk/contracts.ts";
import { holdOf } from "../sdk/setup.ts";

class QuarkRemoved extends matterFailure<QuarkRemoved>()("INSTALLATION_REMOVED", {
  message: "This quark was removed.",
  guidance: "Open Settings → Allowed actions again.",
}) {}
class ActionNoLongerAsked extends matterFailure<ActionNoLongerAsked>()("PERMISSION_UNKNOWN", {
  fields: { title: Schema.String },
  unsent: ["title"],
  message: ({ title }) => `${title} no longer asks for this action.`,
  guidance: "Open Settings → Allowed actions again.",
}) {}
class QuarkNotRunningForActions extends matterFailure<QuarkNotRunningForActions>()(
  "QUARK_NOT_RUNNING",
  {
    fields: { title: Schema.String },
    unsent: ["title"],
    message: ({ title }) => `${title} isn't running, so its actions can't be allowed now.`,
    guidance: "Turn it on in Settings → Quarks, or wait until it runs.",
  },
) {}
/** `label`: what its setup page calls what is missing. */
class ActionNeedsSetup extends matterFailure<ActionNeedsSetup>()("PERMISSION_NEEDS_SETUP", {
  fields: { title: Schema.String, label: Schema.String },
  unsent: ["title", "label"],
  message: ({ title, label }) => `${title} needs setting up first: ${label}`,
  guidance: "Set it up on the page the action names, then turn it on.",
}) {}

/**
 * Why the person's window can't turn allowed action `id` of an installation
 * on or off now, if it can't: only one its package declares changes, and one
 * is turned on only while its quark's process is ready, having said what it
 * still needs, and nothing it needs set up holds it off (`QuarkDescriptor.setup`). Turning one off always
 * works, so a stopped quark's grants can be taken back; a grant saved before
 * a need came stays as the person left it.
 */
export function allowedActionRefusal(
  quark: InstalledQuark | undefined,
  descriptor: QuarkDescriptor | undefined,
  /** The package revision the person's row showed: another one since may
   * reuse the action's ID for something else. */
  revision: string,
  id: string,
  allowed: boolean,
): CodedFailure | undefined {
  if (!quark) return new QuarkRemoved();
  if (quark.revision !== revision) return new QuarkChangedError({ title: quark.manifest.title });
  if (!quark.manifest.permissions?.some((permission) => permission.id === id))
    return new ActionNoLongerAsked({ title: quark.manifest.title });
  if (!allowed) return undefined;
  // Only a running process has said what it still needs: while it starts,
  // after it failed, or for another installation, nothing it needs is known.
  if (descriptor?.installation !== quark.installation || descriptor.status !== "ready")
    return new QuarkNotRunningForActions({ title: quark.manifest.title });
  const held = holdOf(descriptor.setup, id);
  if (held) return new ActionNeedsSetup({ title: quark.manifest.title, label: held.label });
  return undefined;
}

/** Called only by trusted IPC: the exact package shown must still declare it. */
export const setAllowedAction = (
  installation: string,
  revision: string,
  id: string,
  allowed: boolean,
) =>
  Effect.andThen(refused(installation, revision, id, allowed), (permissions) =>
    permissions.set(installation, id, allowed),
  );

/** The person's answer to Matter's card turning an action on, from trusted
 * IPC alone: written only while the switch is still undecided, in the lane
 * every change is saved in (`Permissions.decide`). True when it was written. */
export const decideAllowedAction = (
  installation: string,
  revision: string,
  id: string,
  allowed: boolean,
) =>
  Effect.andThen(refused(installation, revision, id, allowed), (permissions) =>
    permissions.decide(installation, id, allowed),
  );

/** The switches, once the exact package shown may change it as asked. */
const refused = (installation: string, revision: string, id: string, allowed: boolean) =>
  Effect.gen(function* () {
    const states = yield* QuarkStates;
    const refusal = allowedActionRefusal(
      (yield* Ref.get(states.installed)).find((quark) => quark.installation === installation),
      (yield* SubscriptionRef.get(states.state)).quarks.find(
        (quark) => quark.installation === installation,
      ),
      revision,
      id,
      allowed,
    );
    if (refusal) return yield* Effect.fail(refusal);
    return yield* Permissions;
  });
