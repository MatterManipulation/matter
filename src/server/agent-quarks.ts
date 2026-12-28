import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { identityOf } from "../contract/quark-identity.ts";
import { type InstalledQuark, sourceText } from "../home/registry.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { MATTER_REQUESTER } from "../sdk/confirmations.ts";
import type { QuarkDescriptor } from "../sdk/contracts.ts";
import type { QuarkChange } from "../sdk/desktop.ts";
import { type CodedEnvelope, type Problem, problemOf } from "../sdk/errors.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import type {
  QuarkRestartReply,
  QuarkRestartRequest,
  QuarkSwitchReply,
  QuarkSwitchRequest,
} from "../sdk/quark-installs.ts";
import { isThrown, type Thrown } from "../unmoved.ts";
import { type AskContext, personDecides } from "./agent-asks.ts";
import { envelopeOf } from "./agent-envelope.ts";
import { rebuildPass } from "./installer-layers.ts";
import { QuarkChanges } from "./quark-changes.ts";
import { QuarkSet } from "./quarks.ts";
import { Rebuilds } from "./rebuilds.ts";

/** What turning a quark off stops, as its card says it. */
const OFF_STOPS =
  "It stops, with its agents and tools, and quarks that use it go without it until it's on again.";

class UnknownQuark extends matterFailure<UnknownQuark>()("UNKNOWN_QUARK", {
  fields: { quark: Schema.String },
  unsent: ["quark"],
  message: ({ quark }) => `No quark ${quark} is installed.`,
  agentGuidance: `Name one ${MATTER_TOOLS.quarks} lists, by its ID.`,
}) {}

/** Start again is for a quark that failed; any other is left as it is. */
class QuarkNotFailed extends matterFailure<QuarkNotFailed>()("QUARK_NOT_FAILED", {
  fields: { title: Schema.String, off: Schema.Boolean },
  unsent: ["title", "off"],
  message: ({ title }) => `${title} hasn't failed.`,
  agentGuidance: ({ off }) =>
    off
      ? `It is off: ask the person to turn it on with ${MATTER_TOOLS.quarkSwitch}.`
      : `${MATTER_TOOLS.quarks} says how it is.`,
}) {}

/** The least time between an agent's starts of one quark that keeps failing,
 * doubling to five minutes: a start may ask an upstream or run npm, and an
 * agent's loop of restarts would repeat that with nobody watching
 * (`AGENTS.md`, Upstream load). A start that leaves it running clears it; the
 * person's own Start again is never held. */
const RESTART_GAP_MS = 10_000;
const RESTART_GAP_MOST_MS = 300_000;

class QuarkRestartTooSoon extends matterFailure<QuarkRestartTooSoon>()("QUARK_RESTART_TOO_SOON", {
  fields: { title: Schema.String, seconds: Schema.Int },
  unsent: ["title"],
  message: ({ title }) => `${title} just failed to start again.`,
  agentGuidance: ({ seconds }) =>
    `Read why with ${MATTER_TOOLS.quarks}({ quark }) and change what fails; it can be started again in ${seconds} s.`,
}) {}

/** A problem as the agent reads it; one with no code is a change that failed. */
const told = (problem: Problem): CodedEnvelope => envelopeOf(problem, "QUARK_CHANGE_FAILED");
/** A failure as the agent reads it; a change's problem keeps its words. */
const answered = (error: unknown) => told(problemOf(isThrown(error) ? error.error : error));
const refusalOf = (change: QuarkChange) => (change.ok ? undefined : told(change.problem));

/** What turning a quark on or off reaches of main. */
export interface QuarkSwitchPorts {
  /** Every installed quark, on or off. */
  readonly installed: Effect.Effect<readonly InstalledQuark[], Thrown>;
  /** Turns exactly `target` on or off, as one Quarks change. */
  readonly setEnabled: (
    target: ReturnType<typeof identityOf>,
    on: boolean,
  ) => Effect.Effect<QuarkChange, Thrown>;
}

/** Matter's card for an agent's turning `quark` on or off: the quark, where
 * it came from, what turning it off stops, and whether the agent asking is
 * the quark's own, which stops with it. */
function quarkSwitchCard(quark: InstalledQuark, on: boolean, own: boolean) {
  const { title } = quark.manifest;
  return {
    title: on ? `Turn on ${title}?` : `Turn off ${title}?`,
    ...(on ? {} : { summary: OFF_STOPS }),
    rows: [
      { label: "From", value: sourceText(quark.source) },
      ...(!on && own
        ? [{ label: "This agent", value: `${title}'s own: it stops too.`, warn: true }]
        : []),
    ],
    confirmLabel: on ? "Turn on" : "Turn off",
  };
}

/**
 * An agent's `matter_quark_switch`: the person turns the quark on or off on
 * Matter's own card, answered only on Matter's window's connection, and
 * exactly the installation and package the card showed changes; one
 * installed again or updated meanwhile is refused (`QUARK_CHANGED`). One
 * already as asked asks nobody.
 */
export const agentQuarkSwitch = (ports: QuarkSwitchPorts) =>
  Effect.fn("AgentQuarks.switch")(function* (
    { quark, on, agentOf }: QuarkSwitchRequest,
    context: AskContext,
  ) {
    return yield* Effect.gen(function* () {
      const entry = (yield* ports.installed).find((one) => one.manifest.id === quark);
      if (!entry) return yield* new UnknownQuark({ quark });
      if (entry.enabled === on) return { ok: true, on } satisfies QuarkSwitchReply;
      const target = identityOf(entry);
      const refusal = yield* personDecides(
        quarkSwitchCard(entry, on, agentOf === entry.installation),
        `turning ${entry.manifest.title} ${on ? "on" : "off"}`,
        MATTER_REQUESTER,
        context,
      );
      if (refusal) return refusal;
      // Exactly the installation and package the card showed.
      return refusalOf(yield* ports.setEnabled(target, on)) ?? ({ ok: true, on } as const);
    }).pipe(Effect.catch((error) => Effect.succeed<QuarkSwitchReply>(answered(error))));
  });

/** What starting a failed quark again reaches of main. */
export interface QuarkRestartPorts {
  /** The quarks as Matter publishes them. */
  readonly quarks: Effect.Effect<readonly QuarkDescriptor[]>;
  /** The person's Start again (`startQuarkAgain`). */
  readonly startAgain: (id: string) => Effect.Effect<QuarkChange, Thrown>;
  /** The time now, in milliseconds: the clock's, unless a test gives its own. */
  readonly now?: Effect.Effect<number>;
}

/**
 * An agent's `matter_quark_restart`: a quark that failed, or whose build for
 * this Matter failed, starts again as the person's Start again starts it,
 * unasked, since it changes nothing the person chose, and answers how it
 * stands once its start ended. Any other is refused as it is
 * (`QUARK_NOT_FAILED`): one turned off stays off.
 */
export const agentQuarkRestart = (ports: QuarkRestartPorts) => {
  const now = ports.now ?? Clock.currentTimeMillis;
  /** Each quark an agent's start left failed: when it may be started again,
   * and the gap that set it. */
  const held = new Map<string, { until: number; gap: number }>();
  return Effect.fn("AgentQuarks.restart")(function* ({ quark }: QuarkRestartRequest) {
    return yield* Effect.gen(function* () {
      const described = (yield* ports.quarks).find((one) => one.manifest.id === quark);
      if (!described) return yield* new UnknownQuark({ quark });
      if (described.status !== "failed" && !described.rebuild?.failed)
        return yield* new QuarkNotFailed({
          title: described.manifest.title,
          off: described.status === "disabled",
        });
      const pace = held.get(quark);
      const asked = yield* now;
      if (pace && asked < pace.until)
        return yield* new QuarkRestartTooSoon({
          title: described.manifest.title,
          seconds: Math.ceil((pace.until - asked) / 1000),
        });
      const refusal = refusalOf(yield* ports.startAgain(quark));
      // As it stands once its start ended: one that fails again says why.
      const after = (yield* ports.quarks).find((one) => one.manifest.id === quark);
      if (refusal || !after || after.status === "failed" || after.rebuild?.failed) {
        const gap = Math.min(pace ? pace.gap * 2 : RESTART_GAP_MS, RESTART_GAP_MOST_MS);
        held.set(quark, { until: (yield* now) + gap, gap });
      } else held.delete(quark);
      if (refusal) return refusal;
      if (!after) return yield* new UnknownQuark({ quark });
      return {
        ok: true,
        status: after.status,
        ...(after.error ? { problem: after.error } : {}),
      } satisfies QuarkRestartReply;
    }).pipe(Effect.catch((error) => Effect.succeed<QuarkRestartReply>(answered(error))));
  });
};

/** The person's Start again, and an agent's: one whose build for this Matter
 * failed builds again; any other starts again. */
export const startQuarkAgain = (id: string) =>
  Effect.gen(function* () {
    const { quarks } = yield* (yield* QuarkSet).load;
    const quark = quarks.find((each) => each.manifest.id === id);
    if (!quark?.rebuild?.failed) return yield* (yield* QuarkChanges).startAgain(id);
    return yield* (yield* Rebuilds).again(quark, yield* rebuildPass);
  });
