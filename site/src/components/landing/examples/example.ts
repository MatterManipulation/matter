import type { ReactNode } from "react";
import type { AgentEntry } from "../../../../../src/sdk/agent-entries.ts";
import type { AgentAttachment } from "../../../../../src/sdk/attachments.ts";
import { MATTER_SERVER } from "../../../../../src/sdk/matter-names.ts";

/** One request the landing shows Matter answering: what the person asked,
 * what the agent did and said, and the quark's window it opened. */
export interface Example {
  id: string;
  /** The quark's name: the switch's label and its window's title. */
  name: string;
  /** Its window's icon, drawn on a 16-unit grid in the head's ink. */
  icon: ReactNode;
  /** What the whole example shows, for a screen reader. */
  description: string;
  entries: readonly AgentEntry[];
  /** The quarks' tools its turns call, by the names Matter serves them under,
   * with their titles: the transcript reads them as Matter's host would. */
  tools?: Readonly<Record<string, string>>;
  Window(): ReactNode;
}

type ToolKind = "read" | "edit" | "execute" | "other";

/** One step of a turn: the engine's own, titled as Claude names it ("Write
 * shop/quark.json", or a command by what it's for), or a tool on Matter's
 * endpoint by the name Matter serves it under, Matter's own or a quark's. */
export type Step = readonly [title: string, kind: ToolKind] | { tool: string };

/** One turn: what the person asked, with what they attached, the agent's
 * steps, and its reply. */
export interface Turn {
  ask: string;
  attachments?: readonly AgentAttachment[];
  steps: readonly Step[];
  reply: string;
}

/** How long each turn took, and the gap before the next one. */
const TURN_MS = 3 * 60_000;
const GAP_MS = 2 * 60_000;

/** A conversation that just happened, its turns in order, the last ending a
 * minute ago. */
export function conversation(...turns: readonly Turn[]): AgentEntry[] {
  const first = Date.now() - 60_000 - turns.length * (TURN_MS + GAP_MS) + GAP_MS;
  return turns.flatMap((turn, index): AgentEntry[] => {
    const id = `turn-${index}`;
    const at = first + index * (TURN_MS + GAP_MS);
    return [
      {
        kind: "message",
        id: `ask-${index}`,
        at,
        from: { kind: "person" },
        text: turn.ask,
        delivery: { state: "accepted", turn: id },
        ...(turn.attachments ? { attachments: turn.attachments } : {}),
      },
      { kind: "start", id: `start-${index}`, at, turn: id },
      ...turn.steps.map(
        (step, place): AgentEntry => ({
          kind: "tool",
          id: `step-${index}-${place}`,
          at: at + 1000 + place * 1000,
          turn: id,
          status: "completed",
          ...("tool" in step
            ? {
                title: `mcp__${MATTER_SERVER}__${step.tool}`,
                toolKind: "other",
                mcp: { server: MATTER_SERVER, tool: step.tool },
              }
            : { title: step[0], toolKind: step[1] }),
        }),
      ),
      { kind: "reply", id: `reply-${index}`, at: at + TURN_MS, turn: id, text: turn.reply },
      { kind: "turn", id: `end-${index}`, at: at + TURN_MS + 1000, outcome: "completed" },
    ];
  });
}

/** The steps every new quark takes: read the guide, make it from one of the
 * kit's examples, write its files, test, install and open it. */
export function built(id: string, from: string, files: readonly string[]): Step[] {
  return [
    { tool: "matter_quark_guide" },
    [`Make ${id} from the ${from} example`, "execute"],
    ...files.map((file): Step => [`Write ${id}/${file}`, "edit"]),
    [`Run ${id}'s tests`, "execute"],
    { tool: "matter_quark_install_folder" },
    { tool: "matter_window_open" },
  ];
}
