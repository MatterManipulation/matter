import * as Effect from "effect/Effect";
import type { QuarkIdentity } from "../contract/quark-identity.ts";
import { identityOf } from "../contract/quark-identity.ts";
import { type InstalledQuark, QuarkComesWithMatterError, sourceText } from "../home/registry.ts";
import { MATTER_REQUESTER } from "../sdk/confirmations.ts";
import type { QuarkChange } from "../sdk/desktop.ts";
import type { QuarkRemoveReply, QuarkRemoveRequest } from "../sdk/quark-installs.ts";
import { REMOVAL_TAKES } from "../sdk/review.ts";
import type { Thrown } from "../unmoved.ts";
import { type AskContext, personDecides } from "./agent-asks.ts";
import { envelopeOf } from "./agent-envelope.ts";
import { dataFolderOf } from "./quarks.ts";

/** What a removal reaches of the quarks' owners, still promise code. */
export interface RemovalPorts {
  readonly home: string;
  /** Every installed quark, on or off. */
  readonly installed: Effect.Effect<readonly InstalledQuark[], Thrown>;
  /** Removes exactly `target`, from `source`, as one Quarks change. */
  readonly remove: (
    target: QuarkIdentity,
    source: InstalledQuark["source"],
  ) => Effect.Effect<QuarkChange, Thrown>;
}

/**
 * An agent's `matter_quark_remove`: the person confirms, in Matter's own
 * dialog, removing the installed entry it names, and exactly that entry goes,
 * as one Quarks change: one changed since is refused, not removed, and one
 * Matter comes with is refused before the person is asked. What the card
 * says goes, goes, and its data folder stays. Interrupted (its quark gave
 * up) before the change begins, nothing is removed.
 */
export const agentRemovals = (ports: RemovalPorts) =>
  Effect.fn("AgentRemovals.ask")(function* ({ quark }: QuarkRemoveRequest, context: AskContext) {
    const entry = (yield* ports.installed).find((one) => one.manifest.id === quark);
    if (!entry)
      return {
        ok: false,
        code: "UNKNOWN_QUARK",
        message: `No quark ${quark} is installed.`,
        guidance: "Name an installed quark by its ID.",
      } satisfies QuarkRemoveReply;
    const { title } = entry.manifest;
    if (entry.source.kind === "matter") {
      const { code, message, guidance } = new QuarkComesWithMatterError({ title });
      return {
        ok: false,
        code,
        message,
        ...(guidance ? { guidance } : {}),
      } satisfies QuarkRemoveReply;
    }
    const target = identityOf(entry);
    const refusal = yield* personDecides(
      {
        title: `Remove ${title}?`,
        summary: REMOVAL_TAKES,
        rows: [
          { label: "From", value: sourceText(entry.source) },
          { label: "Its files stay in", value: dataFolderOf(ports.home, quark).shown },
        ],
        danger: true,
        confirmLabel: "Remove",
      },
      `removing ${title}`,
      MATTER_REQUESTER,
      context,
    );
    if (refusal) return refusal;
    // Exactly the entry the dialog showed: its installation, revision and source.
    const changed = yield* ports.remove(target, entry.source);
    if (!changed.ok)
      return envelopeOf(changed.problem) ?? (yield* Effect.die(new Error(changed.problem.message)));
    return { ok: true, removed: quark } satisfies QuarkRemoveReply;
  });
