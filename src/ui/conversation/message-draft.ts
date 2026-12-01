import { type ContextItem, contextTitle, type Quote } from "../../sdk/context-items.ts";
import type { Problem } from "../../sdk/errors.ts";
import { type GluonRef, gluonKey } from "../../sdk/gluons.ts";

/** A file or folder under the agent's folder, which the agent reads from
 * the disk: its absolute path, and as the person reads it. */
type PathItem = Extract<ContextItem, { kind: "file" }>;

/** What goes with a message beside its words, as a chip in the row over the
 * box: a passage quoted from an answer, or a path a message or a handed
 * draft carried, which the chip itself holds; or a file attached or a gluon added, which the box's
 * host keeps and the chip names, by the file's key or the gluon's
 * (`gluonKey`). */
export type Chip =
  | { kind: "quote"; id: string; quote: Quote }
  | { kind: "path"; id: string; item: PathItem }
  | { kind: "file"; id: string }
  | { kind: "gluon"; id: string };

/** The items a message carries from its chips, in their order: its quotes and paths. */
export const contextOfChips = (chips: readonly Chip[]): ContextItem[] =>
  chips.flatMap((chip): ContextItem[] =>
    chip.kind === "quote" ? [chip.quote] : chip.kind === "path" ? [chip.item] : [],
  );

/** A path's chip; its ID is its path, so the same one goes in once. */
const pathChip = (item: PathItem): Chip => ({ kind: "path", id: item.path, item });

/** A message being written, as its box's owner keeps it while the box comes
 * and goes: the words typed, and its chips in the order they were added. */
export type MessageDraft = { text: string; chips: readonly Chip[] };

export const EMPTY_DRAFT: MessageDraft = { text: "", chips: [] };

/** The chips as the row shows them: in the order added, those whose item
 * its host no longer holds gone, and what the host holds that no chip names
 * yet (a file attached or a gluon added while the box was closed) after
 * them, in the host's order. */
export function inRow(
  chips: readonly Chip[],
  files: readonly { key: string }[],
  gluons: readonly GluonRef[],
): Chip[] {
  const keys = gluons.map(gluonKey);
  const held = (chip: Chip) =>
    chip.kind === "quote" ||
    chip.kind === "path" ||
    (chip.kind === "file" ? files.some((file) => file.key === chip.id) : keys.includes(chip.id));
  const named = (kind: Chip["kind"], id: string) =>
    chips.some((chip) => chip.kind === kind && chip.id === id);
  return [
    ...chips.filter(held),
    ...files.flatMap(({ key }): Chip[] => (named("file", key) ? [] : [{ kind: "file", id: key }])),
    ...keys.flatMap((id): Chip[] => (named("gluon", id) ? [] : [{ kind: "gluon", id }])),
  ];
}

/** `more` after what the draft holds, a blank line between. */
export function followedBy(draft: MessageDraft, more: string): MessageDraft {
  const text = draft.text.trimEnd();
  return { ...draft, text: text ? `${text}\n\n${more}` : more };
}

/** One thing a message Stop took back couldn't bring back with it, and why,
 * for the one line its box shows. */
export const notBack = (name: string, why: Pick<Problem, "message" | "guidance">) =>
  `${name} couldn't come back: ${why.message}${why.guidance ? ` ${why.guidance}` : ""}`;

/** The chips a message Stop took back carried: its files first, by the keys
 * their copies came back under (`files`), then its quotes and paths in their
 * order, each holding its item again, then its gluons that came back
 * (`gluons`). */
export function chipsOf(
  files: readonly string[],
  context: readonly ContextItem[],
  gluons: readonly GluonRef[],
): Chip[] {
  return [
    ...files.map((key): Chip => ({ kind: "file", id: key })),
    ...context.flatMap((item): Chip[] =>
      item.kind === "text"
        ? [{ kind: "quote", id: crypto.randomUUID(), quote: item }]
        : item.kind === "file"
          ? [pathChip(item)]
          : [],
    ),
    ...gluons.map((gluon): Chip => ({ kind: "gluon", id: gluonKey(gluon) })),
  ];
}

/** What of a message's items no box holds again: its quotes and paths come
 * back as chips, and a link (a message from Matter's box carries none) is said. */
export const unquoted = (context: readonly ContextItem[] = []): string[] =>
  context.flatMap((item) =>
    item.kind === "link"
      ? [
          notBack(contextTitle(item), {
            message: "A message box holds only quotes, paths, files and gluons.",
          }),
        ]
      : [],
  );

/** `back`'s gluons that `held` doesn't hold, each once: those a message Stop
 * took back brings into the draft. */
export function newGluons(held: readonly GluonRef[], back: readonly GluonRef[]): GluonRef[] {
  const keys = new Set(held.map(gluonKey));
  return back.filter((gluon) => {
    const key = gluonKey(gluon);
    if (keys.has(key)) return false;
    keys.add(key);
    return true;
  });
}

/** Where a message Stop took back goes in the draft: its words at `text`,
 * its chips at `chips` in the row. */
export type TakenAt = { text: number; chips: number };

/** The draft with a message Stop took back in it, at `at`: ahead of what the
 * person typed and added (0), or after one taken back before it (where that
 * one ended), so several read in the order sent. Gives where it ends, for
 * the next. */
export function takenBack(
  draft: MessageDraft,
  back: { text: string; chips: readonly Chip[] },
  at: TakenAt = { text: 0, chips: 0 },
): { draft: MessageDraft; end: TakenAt } {
  const words = back.text.trim() ? back.text : "";
  // A blank line between it and what stands before or after it.
  const inserted = !words ? "" : at.text > 0 ? `\n\n${words}` : draft.text ? `${words}\n\n` : words;
  return {
    draft: {
      text: draft.text.slice(0, at.text) + inserted + draft.text.slice(at.text),
      chips: [...draft.chips.slice(0, at.chips), ...back.chips, ...draft.chips.slice(at.chips)],
    },
    end: {
      text: at.text > 0 ? at.text + inserted.length : words.length,
      chips: at.chips + back.chips.length,
    },
  };
}

/** A message's ID, as Matter mints it: 24 lowercase letters and digits. */
export const messageId = () => crypto.randomUUID().replaceAll("-", "").slice(0, 24);
