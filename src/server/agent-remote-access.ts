import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  ADDRESS_TAKEN,
  FUNNEL_ON,
  funnelGuidance,
  NOT_ALLOWED,
  PROGRAM_TAKEN,
  refusedGuidance,
  SERVE_UNREAD,
  stepGuidance,
  stepLine,
  takenGuidance,
} from "../contract/devices-reach.ts";
import type { Connection } from "../door/connection.ts";
import type { Approves, Devices, LinkEnd } from "../door/devices.ts";
import type {
  ListedDevice,
  PairAskReply,
  PairedList,
  RemoteAccessReach,
  RemoteAccessRead,
} from "../quark-host/matter-tools/remote-access.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { type ConfirmationInput, MATTER_REQUESTER } from "../sdk/confirmations.ts";
import type { DevicesReach, DevicesView, PairedDevice } from "../sdk/devices.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import { type AskContext, NoMatterWindow, personDecides } from "./agent-asks.ts";

/** Tailscale didn't turn the forward the person said yes to: `next` is the
 * agent's way, with the command that does it from a terminal. */
class RemoteAccessRefused extends matterFailure<RemoteAccessRefused>()("TAILSCALE_REFUSED", {
  fields: { next: Schema.String },
  unsent: ["next"],
  message: NOT_ALLOWED,
  agentGuidance: ({ next }) => next,
}) {}

/** Tailscale isn't what the person's card named any more: nothing is turned. */
class RemoteAccessChanged extends matterFailure<RemoteAccessChanged>()("REMOTE_ACCESS_CHANGED", {
  message: "Tailscale changed while the person decided, so nothing was turned.",
  agentGuidance: `Read it again with ${MATTER_TOOLS.remoteAccess}, then ask again.`,
}) {}

/** Remote access is ready but off: no device can open a link. */
class RemoteAccessOff extends matterFailure<RemoteAccessOff>()("REMOTE_ACCESS_OFF", {
  message: "Remote access is off, so no device can pair.",
  agentGuidance: `${MATTER_TOOLS.remoteAccessSet} turns it on once the person confirms; then ask again.`,
}) {}

/** A step is left, or Funnel puts Matter's address on the internet. */
class RemoteAccessNotReady extends matterFailure<RemoteAccessNotReady>()(
  "REMOTE_ACCESS_NOT_READY",
  {
    message: "Remote access isn't ready, so no device can pair.",
    agentGuidance: `${MATTER_TOOLS.remoteAccess} says what is left.`,
  },
) {}

/** No Matter window to show a pairing code in. */
const noWindowToPair = () =>
  new NoMatterWindow({
    nowhere: "show the code",
    instead:
      "The person presses Pair a phone in Settings → Connections themselves, on a device already paired",
  });

/** Why no device got in through an agent's link, as the agent reads it. */
const NOT_PAIRED: Readonly<Record<Extract<LinkEnd, { ended: unknown }>["ended"], string>> = {
  refused: "The person refused the device on Matter's card.",
  unanswered: "No answer came on Matter's card within two minutes, or the device stopped waiting.",
  closed: "The person closed the sheet, so its code no longer works.",
  replaced: "Another pairing link took its place, or a device was unpaired, so it no longer works.",
  expired: "Its five minutes passed with no device opening it.",
  unsaved: "Matter couldn't save the device, so it isn't paired.",
};

/** What Matter open to devices means, and what acts on it: the person pairs
 * each new device, and lets it in at their yes on Matter's card. Said so an
 * agent never opens it unknowingly to a device paired before, as a lost phone. */
const PAIR_NEXT = `Devices paired before can reach Matter now. ${MATTER_TOOLS.remoteAccessPair} shows the person a code to scan with a new device, which gets in only at their yes on Matter's card.`;

/** What an agent does while Serve sends Matter's address elsewhere on this
 * computer: nothing of Tailscale's; the person turns that off where it is. */
const TAKEN_NEXT =
  "Tell the person: another Matter on this computer is open to their devices at Matter's address; they turn Remote access off there, then call again. Never change Tailscale Serve yourself.";

/** What an agent's ask to pair needs of the server: Matter's window's
 * connection, while one is live, and the person's yes on the card that names
 * the device. */
export interface PairingPorts {
  readonly window: () => Connection["Service"] | undefined;
  readonly approves: Approves;
}

/** Matter's card for an agent's opening Matter to the person's devices, at
 * `address`, or closing it: no more than the code gives, as on a Tailscale
 * network shared with others their devices reach the address too, and only
 * pairing lets one in. */
const remoteAccessCard = (on: boolean, address: string): ConfirmationInput =>
  on
    ? {
        title: "Open Matter to your devices?",
        summary: `Matter becomes reachable on your Tailscale network at ${address}. A device still has to be paired to get in, and devices paired before can open Matter again.`,
        rows: [],
        confirmLabel: "Turn on",
      }
    : {
        title: "Stop opening Matter to your devices?",
        summary:
          "Matter stops being reachable on your Tailscale network, and every device open on it now is let out. Paired devices stay paired and come back when it is on again; remove one in Settings → Connections.",
        rows: [],
        confirmLabel: "Turn off",
      };

/** The computer's day `at` falls on, as `2026-11-17`. */
const dayOf = (at: number) => {
  const day = new Date(at);
  const two = (part: number) => String(part).padStart(2, "0");
  return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
};

/** A paired device as an agent reads it: by name, never its ID. */
const listedOf = ({ name, paired, used, connected }: PairedDevice): ListedDevice => ({
  name,
  lastUsed: dayOf(used ?? paired),
  ...(connected ? { connected: true } : {}),
});
/** The devices as an agent reads them, or the page's words for why none can be. */
const pairedOf = (view: DevicesView): PairedList =>
  view.ok ? view.devices.map(listedOf) : { unreadable: view.problem.message };

/** Whether `reach` is the forward turned `on` as asked; a step or Funnel
 * is neither way. */
const turned = (reach: DevicesReach, on: boolean) =>
  reach.kind !== "step" &&
  reach.kind !== "funnel" &&
  reach.kind !== "taken" &&
  reach.kind !== "unknown" &&
  (reach.kind === "address") === on;
/** A reach no turn acts on: a step left, Funnel on for Matter's address, or
 * that address forwarded elsewhere on this computer. */
const unturnable = (
  reach: DevicesReach,
): reach is Extract<DevicesReach, { kind: "step" | "funnel" | "taken" | "unknown" }> =>
  reach.kind === "step" ||
  reach.kind === "funnel" ||
  reach.kind === "taken" ||
  reach.kind === "unknown";

/**
 * An agent's `matter_remote_access` and `matter_remote_access_set`, over the
 * computer's `devices` on `platform`: the reach as the agent reads it, with
 * what acts next and the devices paired, and the person's card before any turn. A step left, or a
 * forward already as asked, or Funnel on for Matter's address, asks nobody
 * and turns nothing. Tailscale's
 * refusal, or a turn that left the forward as it was, is the agent's
 * `TAILSCALE_REFUSED`, with the command. Matter runs no command of a step.
 */
export const agentRemoteAccess = (
  devices: Devices["Service"],
  pairing: PairingPorts,
  platform: NodeJS.Platform = process.platform,
) => {
  /** `reach` as the agent reads it. */
  const readOf = (reach: DevicesReach): RemoteAccessReach =>
    reach.kind === "address"
      ? { ok: true, kind: "on", on: true, address: reach.address, next: PAIR_NEXT }
      : reach.kind === "funnel"
        ? {
            ok: true,
            kind: "funnel",
            funnel: true,
            says: FUNNEL_ON,
            next: funnelGuidance(reach.command, platform),
          }
        : reach.kind === "unknown"
          ? {
              ok: true,
              kind: "unknown",
              on: false,
              says: SERVE_UNREAD,
              next: "Run `tailscale serve status` to see what Serve does there and tell the person; never change Tailscale Serve yourself. Then call again.",
            }
          : reach.kind === "taken"
            ? reach.command === undefined
              ? { ok: true, kind: "taken", on: false, says: ADDRESS_TAKEN, next: TAKEN_NEXT }
              : {
                  ok: true,
                  kind: "taken",
                  on: false,
                  says: PROGRAM_TAKEN,
                  next: takenGuidance(reach.command, platform),
                }
            : reach.kind === "command" && reach.refused
              ? // The switch is on, and Tailscale refused it as Matter started.
                {
                  ok: true,
                  kind: "refused",
                  on: false,
                  says: NOT_ALLOWED,
                  next: refusedGuidance(reach.command, platform),
                }
              : reach.kind === "command"
                ? {
                    ok: true,
                    kind: "off",
                    on: false,
                    next: `${MATTER_TOOLS.remoteAccessSet} turns it on once the person confirms.`,
                  }
                : {
                    ok: true,
                    kind: "step",
                    step: reach.step,
                    says: stepLine(reach.step, "computer"),
                    next: stepGuidance(reach.step, platform),
                  };
  return {
    read: Effect.map(
      Effect.all([devices.reach, devices.view], { concurrency: "unbounded" }),
      ([reach, view]): RemoteAccessRead => ({ ...readOf(reach), devices: pairedOf(view) }),
    ),
    set: Effect.fn("AgentRemoteAccess.set")(function* (on: boolean, context: AskContext) {
      const before = yield* devices.reach;
      if (unturnable(before) || turned(before, on)) return readOf(before);
      const refusal = yield* personDecides(
        remoteAccessCard(on, before.address),
        on ? "opening Matter to their devices" : "closing Matter to their devices",
        MATTER_REQUESTER,
        context,
      );
      if (refusal) return refusal;
      // The yes was to that address: a Tailscale that changed meanwhile (another
      // account, another network) is turned nowhere, and the agent asks again.
      const now = yield* devices.reach;
      if (unturnable(now) || now.address !== before.address)
        return yield* new RemoteAccessChanged();
      // Refused or not, what Tailscale says now settles it.
      const after = yield* devices
        .serve(on)
        .pipe(Effect.catchTag("TAILSCALE_REFUSED", () => devices.reach));
      if (!unturnable(after) && !turned(after, on))
        return yield* new RemoteAccessRefused({ next: refusedGuidance(after.command, platform) });
      return readOf(after);
    }),
    /**
     * An agent's `matter_remote_access_pair`: with Remote access on, a link
     * made for Matter's window, shown there in a sheet with nothing to copy,
     * and ended with it. It answers what became of that link alone, once,
     * and never anything of it: a device paired by any other link settles
     * nothing. The person's yes on the device's card is the gate; this
     * asks nothing before the sheet.
     */
    pair: Effect.fn("AgentRemoteAccess.pair")(function* (context: AskContext) {
      const reach = yield* devices.reach;
      if (reach.kind === "command") return yield* new RemoteAccessOff();
      if (reach.kind !== "address") return yield* new RemoteAccessNotReady();
      const window = pairing.window();
      if (!window) return yield* noWindowToPair();
      const ends = yield* Deferred.make<LinkEnd>();
      // From the moment the link exists, a call that is cancelled ends it: no
      // code stays live, on screen or not, with nobody waiting on it.
      const end = yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const link = yield* devices.link(window, pairing.approves, ends);
          // The window went between: its link ends unseen.
          if (!window.push("matter.devices.onPairAsked", link)) {
            yield* devices.hideLink(window);
            return yield* noWindowToPair();
          }
          // The person has the sheet, then the card: the call waits on them.
          context.turns?.("asking");
          return yield* restore(Deferred.await(ends)).pipe(
            Effect.onInterrupt(() => devices.hideLink(window)),
          );
        }),
      );
      context.turns?.(
        "paired" in end
          ? "confirmed"
          : end.ended === "expired" || end.ended === "unanswered"
            ? "timeout"
            : "cancelled",
      );
      return "paired" in end
        ? ({ ok: true, paired: end.paired } satisfies PairAskReply)
        : ({ ok: true, paired: false, why: NOT_PAIRED[end.ended] } satisfies PairAskReply);
    }),
  };
};
