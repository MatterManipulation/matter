import { createHash } from "node:crypto";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import type { AgentStateNews } from "../sdk/agent-controls.ts";
import type { AgentState } from "../sdk/agent-state.ts";
import { type ConversationAddress, targetKey } from "../sdk/conversations.ts";

/** What every page was told last of one conversation's state. */
interface Told {
  /** The life it is of: a quark's agent made again under its key is another. */
  readonly life: string;
  seq: number;
  /** Each part's digest; none for one a page may hold otherwise. */
  readonly parts: Map<keyof AgentState, string>;
}

const digest = (part: unknown) => createHash("sha1").update(JSON.stringify(part)).digest("base64");
const partsOf = (state: AgentState) =>
  (Object.entries(state) as [keyof AgentState, unknown][]).filter(([, part]) => part !== undefined);

/**
 * What of each conversation's state its news tells every page: a part as it
 * changes, and no other, as T3 Code leaves a provider's unchanged lists out
 * of its deltas. An agent's state holds its engine's whole list of commands
 * (45 KB), and a batch of its words goes ten times a second. A page has the
 * rest from the snapshot it read, so a snapshot is answered by way of
 * `read`: a part that already differs there from what was told is told with
 * the next news whatever it is by then, and a snapshot older than the news
 * told meanwhile is read again.
 */
export function makeToldStates() {
  const told = new Map<string, Told>();
  const lifeOf = (address: ConversationAddress) => (address.kind === "quark" ? address.record : "");
  const heldOf = (address: ConversationAddress) => {
    const held = told.get(targetKey(address));
    return held?.life === lifeOf(address) ? held : undefined;
  };
  return {
    /** What news numbered `seq` tells of `state`: none when nothing changed,
     * the whole when nothing was told of this life, or its numbers began again,
     * with what a snapshot of it held gone. */
    parts(
      address: ConversationAddress,
      seq: number,
      state: AgentState,
    ): AgentStateNews | undefined {
      const before = heldOf(address);
      const known = before && seq > before.seq ? before.parts : new Map<keyof AgentState, string>();
      const now = new Map(partsOf(state).map(([name, part]) => [name, digest(part)] as const));
      told.set(targetKey(address), { life: lifeOf(address), seq, parts: now });
      const changed = partsOf(state).filter(([name]) => known.get(name) !== now.get(name));
      const gone = [...known.keys()].filter((name) => !now.has(name));
      if (changed.length + gone.length === 0) return undefined;
      return Object.fromEntries([...changed, ...gone.map((name) => [name, undefined])]);
    },
    /** A snapshot numbered `seq`, of `state`, is answered now: false when
     * news after it was told already, so it is read again first. The first
     * of a life is kept too: what it holds may be gone by the first news. */
    read(address: ConversationAddress, seq: number, state: AgentState): boolean {
      const held = heldOf(address) ?? { life: lifeOf(address), seq, parts: new Map() };
      if (held.seq > seq) return false;
      told.set(targetKey(address), held);
      const now = new Map(partsOf(state).map(([name, part]) => [name, digest(part)] as const));
      // Told next whatever it is then: gone too, which a part held says.
      for (const name of new Set([...held.parts.keys(), ...now.keys()]))
        if (held.parts.get(name) !== now.get(name)) held.parts.set(name, "");
      return true;
    },
    /** Every page was sent its whole journal, numbered afresh. */
    forget: (address: ConversationAddress) => void told.delete(targetKey(address)),
    /** The agent process ended: its conversations' numbers begin again. */
    clear: () => told.clear(),
  };
}

/** The states every page was told, which the news and the snapshots share. */
export class ToldStates extends Context.Service<ToldStates, ReturnType<typeof makeToldStates>>()(
  "@matter/server/ToldStates",
) {
  static readonly layer = Layer.sync(this, makeToldStates);
}
