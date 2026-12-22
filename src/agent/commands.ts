import type { Command } from "../sdk/agent-commands.ts";
import { isCommandText } from "../sdk/turn-answer.ts";

export type { Command } from "../sdk/agent-commands.ts";

/** Caps on what an engine advertises, so a faulty engine can't push an
 * unbounded list to the window (Claude with user and quark skills already
 * exceeds 200 commands). */
const COMMANDS_MAX = 1_000;
const NAME_MAX = 200;
const TEXT_MAX = 500;

/** The engine's advertised commands as the menu offers them: bounded, with
 * exact repeats dropped (an engine has been seen advertising one twice). A
 * name is a command's identity, so one too long to offer is left out, never
 * cut; it still runs when typed. */
export function boundCommands(advertised: readonly Command[]): Command[] {
  const commands: Command[] = [];
  const seen = new Set<string>();
  for (const { name, description: about, hint: typed, skill } of advertised) {
    if (commands.length >= COMMANDS_MAX) break;
    if (name.length > NAME_MAX) continue;
    const description = about?.slice(0, TEXT_MAX);
    const hint = typed?.slice(0, TEXT_MAX);
    const identity = JSON.stringify([name, description, hint ?? null]);
    if (!name || seen.has(identity)) continue;
    seen.add(identity);
    commands.push({
      name,
      ...(description ? { description } : {}),
      ...(hint ? { hint } : {}),
      ...(skill ? { skill } : {}),
    });
  }
  return commands;
}

/** Whether the engine may run a message as a command rather than read it:
 * the person's words alone, starting with `/` (after spaces, for Codex). Each
 * engine reads the name its own way, so any such text counts, listed or not;
 * with attachments, or from Matter, it is a message. */
export function isCommand(message: {
  kind: "user" | "matter";
  text: string;
  attachments?: readonly unknown[];
}): boolean {
  return message.kind === "user" && isCommandText(message);
}
