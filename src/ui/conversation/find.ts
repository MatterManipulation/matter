import type { ToolCalls } from "../../sdk/agents.ts";
import { contextTitle } from "../../sdk/context-items.ts";
import { attachmentName } from "./attachments.tsx";
import { editPreview } from "./diff-lines.ts";
import type { Part, Row } from "./flow-types.ts";
import { planAt, shownParts, stepsSummary, thoughtsTogether } from "./folding.ts";
import { markdownWords } from "./markdown/words.ts";
import { answeredWords, askedLines } from "./requests.ts";
import { subagentWordsKey } from "./subagent-reading.ts";
import { terminalSpans } from "./terminal-output.ts";
import { insideForAgent, type QuarkTools, stepOf } from "./tool-steps.ts";
import type { ConversationTool as ToolEntry } from "./types.ts";
import { servedLine, taskLine, workSentence } from "./work-sentences.ts";
import { shortPaths } from "./work-status.ts";

/** Where words occur in text that is drawn in pieces (a page's text nodes). */

/** A place in the pieces: which piece, and how far into it. */
type PiecePlace = readonly [piece: number, offset: number];

/** A match: where it starts and where it ends. */
export interface PieceMatch {
  start: PiecePlace;
  end: PiecePlace;
}

/** Each place `query` occurs in `pieces` read as one text, ignoring case, in
 * order and never overlapping: a match may run across pieces, as words do
 * across a bold one. None for a query of only spaces. */
export function findAcross(pieces: readonly string[], query: string): PieceMatch[] {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return [];
  // Lower case where that keeps a piece's length, so offsets stay its own.
  const text = pieces
    .map((piece) => {
      const lower = piece.toLowerCase();
      return lower.length === piece.length ? lower : piece;
    })
    .join("");
  // Where each piece starts in the whole.
  const starts: number[] = [];
  let at = 0;
  for (const piece of pieces) {
    starts.push(at);
    at += piece.length;
  }
  /** The piece holding offset `offset` of the whole, and where in it; an end
   * falls in the piece it ends, never at the start of the next. */
  const placeOf = (offset: number, end: boolean): PiecePlace => {
    let piece = starts.findLastIndex((start) => (end ? start < offset : start <= offset));
    if (piece < 0) piece = 0;
    return [piece, offset - (starts[piece] ?? 0)];
  };
  const found: PieceMatch[] = [];
  for (
    let from = text.indexOf(wanted);
    from >= 0;
    from = text.indexOf(wanted, from + wanted.length)
  )
    found.push({ start: placeOf(from, false), end: placeOf(from + wanted.length, true) });
  return found;
}

/** A match's data address survives a row being unmounted or text streaming. */
export interface ConversationMatch {
  row: string;
  record: string;
  folds: readonly string[];
  nth: number;
}

/** Search the full words, never a folded note's repeated one-line preview.
 * Terminal control sequences are read as the terminal displays them, and a
 * quark's steps by the titles its rows draw them under (`quarkTools`). A
 * subagent is found by what its row says: its title and its line. A turn's
 * plan is found where it is drawn (`planAt`), which depends on whether its
 * row is the one whose turn runs (`live`, its key). */
export function findRows(
  rows: readonly Row[],
  query: string,
  shown: ToolCalls = "showAll",
  quarkTools?: QuarkTools,
  waiting: ReadonlySet<string> = new Set(),
  live?: string,
): ConversationMatch[] {
  if (!query.trim()) return [];
  const matches: ConversationMatch[] = [];
  const seen = new Map<string, number>();
  const add = (row: string, record: string, text: string, folds: readonly string[]) => {
    for (const _ of findAcross([text], query)) {
      const nth = seen.get(record) ?? 0;
      matches.push({ row, record, folds, nth });
      seen.set(record, nth + 1);
    }
  };
  const callText = (row: string, call: ToolEntry, folds: readonly string[]) => {
    // As its row shows it: a long path by its file's name.
    add(row, call.id, shortPaths(stepOf(call, quarkTools).label), folds);
    // In its card's place, in view.
    if (call.ended) add(row, call.id, call.ended, folds);
    if (insideForAgent(call)) return;
    const under = [...folds, `step:${call.id}`];
    if (call.locations && call.locations.length > 1)
      add(
        row,
        call.id,
        call.locations
          .map(({ path, line }) => (line === undefined ? path : `${path}:${line}`))
          .join("\n"),
        under,
      );
    for (const diff of call.diffs ?? [])
      add(
        row,
        call.id,
        [
          diff.path,
          ...editPreview(diff).map((line) =>
            line.sign === "…"
              ? `${line.omitted} ${line.omitted === 1 ? "line" : "lines"}`
              : line.sign + line.text,
          ),
        ].join("\n"),
        under,
      );
    if (call.input) add(row, call.id, `input ${sizeWords(call.inputChars)}\n${call.input}`, under);
    add(
      row,
      call.id,
      terminalSpans(
        call.diffs?.length && call.status !== "failed"
          ? ""
          : call.output
            ? `result ${sizeWords(call.outputChars)}\n${call.output}`
            : "",
      )
        .map((span) => span.text)
        .join(""),
      under,
    );
  };
  const parts = (row: string, items: readonly Part[], folds: readonly string[]) => {
    for (const part of items) {
      switch (part.kind) {
        case "text":
          add(row, part.key, readWords(part), folds);
          break;
        // A thought opens from its row.
        case "thought":
          add(row, part.key, readWords(part), [...folds, `thought:${part.key}`]);
          break;
        case "tool":
          callText(row, part.call, folds);
          break;
        case "tools":
          add(row, part.key, shortPaths(workSentence(stepsSummary(part.parts, quarkTools))), folds);
          parts(row, thoughtsTogether(part.parts), [...folds, `run:${part.key}`]);
          break;
        case "subagents":
          for (const child of part.calls) {
            // Its row cuts its words at its width: a match shows them whole.
            const under = [...folds, subagentWordsKey(child.key)];
            add(row, child.key, stepOf(child.call, quarkTools).label, under);
            add(row, child.key, child.preview ?? "", under);
          }
          break;
        case "proposal":
          add(row, part.key, readWords(part.proposal), [...folds, `proposal:${part.key}`]);
          break;
        case "answer":
          add(row, part.key, `${answeredWords(part.answer) ?? ""}${part.answer.note ?? ""}`, folds);
          break;
        case "asked":
          for (const line of askedLines(part.asked))
            add(row, part.key, `${line.asked}${line.replied ?? ""}`, folds);
          break;
        case "page":
          add(row, row, part.page.title ?? "Page", folds);
          break;
        case "card":
          add(row, part.key, `${servedLine(part.row, quarkTools)}${part.row.ended ?? ""}`, folds);
          break;
        default: {
          const unknown: never = part;
          return unknown;
        }
      }
    }
  };
  for (const row of rows) {
    if (row.kind === "agent") {
      if (row.fold)
        parts(row.key, thoughtsTogether(shownParts(row.fold.steps, shown, waiting)), [
          `turn:${row.key}`,
        ]);
      const drawn = shownParts(row.parts, shown, waiting);
      const at = planAt(drawn, row.plan, row.key === live) ?? drawn.length;
      parts(row.key, drawn.slice(0, at), []);
      if (row.plan)
        add(row.key, row.plan.id, row.plan.steps.map((step) => step.content).join("\n"), [
          `plan:${row.plan.id}`,
        ]);
      parts(row.key, drawn.slice(at), []);
    } else if (row.kind === "subagent-ended") {
      // As its row shows it; its words show whole while a match is in them.
      const under = [subagentWordsKey(row.key)];
      add(row.key, row.key, stepOf(row.part.call, quarkTools).label, under);
      add(row.key, row.key, row.end.line, under);
    } else if (row.kind === "user" || row.kind === "matter") {
      add(
        row.key,
        row.key,
        row.entry.task ? taskLine(row.entry.task, quarkTools) : readWords(row.entry),
        [`message:${row.key}`],
      );
      for (const item of row.entry.context ?? [])
        add(
          row.key,
          row.key,
          item.kind === "text" && item.source
            ? (item.text.trim().split("\n")[0] ?? "")
            : contextTitle(item),
          [],
        );
      for (const item of row.entry.attachments ?? [])
        add(row.key, row.key, attachmentName(item), []);
      if (row.entry.data !== undefined)
        add(row.key, row.key, row.entry.data, [`message:${row.key}`]);
      if (row.entry.task && "card" in row.entry.task && row.entry.task.card)
        add(row.key, row.key, strings(row.entry.task.card.data), [`task:${row.key}`]);
    } else if (
      // A failure's sentence, which may be the only place its words are; Matter's
      // other lines (how long it worked, compactions, forks, cut-offs, limits)
      // are its own status, not what was said.
      row.kind === "line" &&
      row.tone === "problem" &&
      !row.end?.heldCutOff &&
      !(row.end?.outcome === "failed" && row.end.cause?.kind === "usageLimit")
    )
      add(row.key, row.key, row.text, []);
  }
  return matches;
}

const strings = (value: unknown): string =>
  typeof value === "string"
    ? value
    : value && typeof value === "object"
      ? Object.values(value).map(strings).join("\n")
      : "";

// Records are immutable: a streamed replacement owns a new reading, and old
// readings leave with their records. Typing a query never reparses Markdown.
const readings = new WeakMap<{ text: string }, string>();
function readWords(record: { text: string }): string {
  const known = readings.get(record);
  if (known !== undefined) return known;
  const text = markdownWords(record.text);
  readings.set(record, text);
  return text;
}

/** What a payload costs the context, as an estimate (characters / 4): named
 * approximate, for a call whose result filled the context. */
export function sizeWords(chars: number | undefined): string {
  if (chars === undefined) return "";
  const tokens = Math.round(chars / 4);
  return `~${tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}K` : tokens} tokens`;
}
