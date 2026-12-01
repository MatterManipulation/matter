// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/composer-logic.ts
import type { Command } from "../../sdk/agent-commands.ts";
import type { SendKey } from "../../sdk/chat.ts";

/**
 * What the person is typing that the box offers to complete, at the caret: a
 * command at the message's start (`/`), the only place either engine reads
 * one; a skill (`$`) or a file or folder (`@`) wherever a word starts. The
 * word runs from `start`, its sign included, to `end`, the next space after
 * the caret; `query` is what is typed between the sign and the caret.
 */
export type Trigger = {
  kind: "command" | "skill" | "path";
  query: string;
  start: number;
  end: number;
};

const space = /\s/;

export function triggerAt(text: string, caret: number): Trigger | undefined {
  let start = caret;
  while (start > 0 && !space.test(text[start - 1] ?? "")) start--;
  let end = caret;
  while (end < text.length && !space.test(text[end] ?? "")) end++;
  const word = text.slice(start, caret);
  const query = word.slice(1);
  switch (word[0]) {
    case "/":
      // A path such as /usr/bin is words, as is a slash after other words.
      return text.slice(0, start).trim() === "" && !query.includes("/")
        ? { kind: "command", query, start, end }
        : undefined;
    case "$":
      // "$5" is a price.
      return /^\d/.test(query) ? undefined : { kind: "skill", query, start, end };
    case "@":
      return { kind: "path", query, start, end };
    default:
      return undefined;
  }
}

/** The text with the trigger's word replaced by `inserted`, and where the
 * caret goes: after it. One space after the word goes with it when
 * `inserted` ends in one, so nothing doubles. */
export function replaced(
  text: string,
  trigger: Pick<Trigger, "start" | "end">,
  inserted: string,
): { text: string; caret: number } {
  const after = text.slice(trigger.end);
  const rest = inserted.endsWith(" ") || !inserted ? after.replace(/^ /, "") : after;
  const before = text.slice(0, trigger.start);
  // Taken out of the middle of words, one space stays between them.
  const joined =
    !inserted && before && rest && !space.test(before.at(-1) ?? "") ? ` ${rest}` : rest;
  return { text: before + inserted + joined, caret: before.length + inserted.length };
}

/** A skill picked for the message, as its engine reads one: Codex's as
 * `$name` where it was typed; Claude's as the message's leading `/name`,
 * the rest of the words after it. */
export function withSkill(
  text: string,
  trigger: Pick<Trigger, "start" | "end">,
  skill: Pick<Command, "name" | "skill">,
): { text: string; caret: number } {
  if (skill.skill !== "leading") return replaced(text, trigger, `$${skill.name} `);
  const lead = `/${skill.name} `;
  return { text: lead + replaced(text, trigger, "").text.trimStart(), caret: lead.length };
}

/** The commands or skills whose names hold `query`, those starting with it
 * first, each group in the engine's own order, which puts its core commands
 * first. */
export function matching<T extends { name: string }>(items: readonly T[], query: string): T[] {
  const typed = query.toLowerCase();
  const starts = (item: T) => item.name.toLowerCase().startsWith(typed);
  return items
    .filter((item) => item.name.toLowerCase().includes(typed))
    .sort((a, b) => Number(starts(b)) - Number(starts(a)));
}

/** Enter with no other key held: a one-line field's, whose keys never change what Enter does there. */
export const NO_KEYS = { shift: false, alt: false, command: false } as const;

/** Whether Enter, pressed with these keys held, sends `text` (rather than
 * starting a new line): under a finger never, where a thumb's Return makes a
 * line and the Send button sends, as T3 Code's phone box does; with keys,
 * Shift or Alt never send, the command key always does, and plain Enter does
 * as `key` says. Every box that sends on Enter asks this. */
export function enterSends(
  held: { shift: boolean; alt: boolean; command: boolean },
  text: string,
  key: SendKey,
  finger: boolean,
): boolean {
  if (finger || held.shift || held.alt) return false;
  if (held.command) return true;
  return key === "enter" || (key === "mod-enter-multiline" && !text.includes("\n"));
}
