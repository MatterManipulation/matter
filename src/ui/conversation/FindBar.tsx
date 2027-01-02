import {
  type MouseEvent,
  type RefObject,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ToolCalls } from "../../sdk/agents.ts";
import { useEscapeToClose } from "../escape-stack.ts";
import { Icon } from "../icons.tsx";
import { Tooltip } from "../Tooltip.tsx";
import { type ConversationMatch, findAcross, findRows } from "./find.ts";
import type { Row } from "./flow-types.ts";
import type { QuarkTools } from "./tool-steps.ts";
import { EntryDetailsContext } from "./transcript-context.tsx";
import { useFinger } from "./use-finger.ts";

/** The highlights a find draws, as conversation.css styles them. */
const FOUND = "conversation-found";
const CURRENT = "conversation-found-current";

/** The page's highlights, where the browser draws them (CSS Custom Highlight API). */
const highlights = () =>
  typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined"
    ? CSS.highlights
    : undefined;

/** Every text node under `root`, in order, but those in a summary of words
 * drawn in full elsewhere (`data-find-skip`, a folded note's line), which Find
 * doesn't search: a match counts once, and opening the fold renumbers none. */
function textNodes(root: HTMLElement): Text[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node instanceof Element && node.hasAttribute("data-find-skip")
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    if (node instanceof Text) nodes.push(node);
  return nodes;
}

/** A place the query reads: its range, and which it is: the `nth` in the
 * conversation's record it is in (`record`, its `data-entry` or `data-row`,
 * or the element it is drawn in where it is in none), which other records
 * changing leave as it was, and how far into all the text searched it starts,
 * for when its record went. */
interface Match {
  range: Range;
  record: string | Element;
  nth: number;
  at: number;
}

/** The record of the conversation `node` is drawn in: its key, or, in none,
 * the element itself, so text outside every record is never one record. */
function recordOf(node: Node): string | Element {
  const holder = node.parentElement?.closest("[data-entry], [data-row]");
  return (
    holder?.getAttribute("data-entry") ??
    holder?.getAttribute("data-row") ??
    node.parentElement ??
    ""
  );
}

/** Each place `query` reads in what `root` draws. */
function matchesIn(root: HTMLElement, query: string): Match[] {
  const nodes = textNodes(root);
  const starts: number[] = [];
  let length = 0;
  for (const node of nodes) {
    starts.push(length);
    length += node.data.length;
  }
  const seen = new Map<string | Element, number>();
  return findAcross(
    nodes.map((node) => node.data),
    query,
  ).flatMap(({ start, end }) => {
    const from = nodes[start[0]];
    const to = nodes[end[0]];
    if (!from || !to) return [];
    const range = document.createRange();
    range.setStart(from, start[1]);
    range.setEnd(to, end[1]);
    const record = recordOf(from);
    const nth = seen.get(record) ?? 0;
    seen.set(record, nth + 1);
    return [{ range, record, nth, at: (starts[start[0]] ?? 0) + start[1] }];
  });
}

/**
 * Find in a conversation: what the person types is found, case aside, in
 * what the conversation draws (`within`), all of it marked and the current
 * match brought into view (`onReveal`); Enter goes to the next, Shift+Enter
 * to the one before, and Escape closes it, the marks going with it. Work
 * folded away opens only for the selected match. What
 * it finds follows the conversation as it changes.
 */
export function FindBar({
  asked,
  rows,
  shown,
  quarkTools,
  waiting,
  live,
  rest,
  onSelect,
  within,
  onReveal,
  onClose,
}: {
  /** How often the person asked for it while it was open: each time, what they typed is selected. */
  asked: number;
  rows: readonly Row[];
  shown: ToolCalls;
  /** The quarks' tools the rows were drawn with, so a step is found by the title it shows. */
  quarkTools: QuarkTools | undefined;
  waiting: ReadonlySet<string>;
  /** The row whose turn runs, by its key: its plan reads last. */
  live: string | undefined;
  /** Earlier messages aren't searched yet: they load, or couldn't. */
  rest?: "loading" | "unread" | undefined;
  onSelect(match: ConversationMatch | undefined): void;
  within: RefObject<HTMLElement | null>;
  onReveal(range: Range): void;
  onClose(): void;
}) {
  const [query, setQuery] = useState("");
  const details = useContext(EntryDetailsContext);
  const trimmedToLoad =
    query.trim() && details
      ? [...details.trimmed].filter((id) => !details.loading.has(id) && !details.failed.has(id))
      : [];
  const trimmedKey = trimmedToLoad.join("\0");
  useEffect(() => {
    if (trimmedKey) void details?.load(trimmedKey.split("\0"));
  }, [trimmedKey, details]);
  const pendingDetails = Boolean(
    query.trim() && details && (details.loading.size > 0 || trimmedToLoad.length > 0),
  );
  const unreadDetails = Boolean(
    query.trim() && details && details.trimmed.size > 0 && !pendingDetails,
  );
  const effectiveRest =
    rest === "loading" || pendingDetails
      ? "loading"
      : (rest ?? (unreadDetails ? "unread" : undefined));
  // A layer of its conversation's window: Escape there, or the page's Back, closes it.
  useEscapeToClose(onClose, true, () => within.current);
  const matches = useMemo(
    () => findRows(rows, query, shown, quarkTools, waiting, live),
    [rows, query, shown, quarkTools, waiting, live],
  );
  const [current, setCurrent] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const status = useId();
  useEffect(() => {
    if (asked) field.current?.select();
  }, [asked]);
  const select = useEffectEvent(onSelect);
  const previous = useRef<{ matches: ConversationMatch[]; query: string }>({
    matches: [],
    query: "",
  });
  useLayoutEffect(() => {
    const before = previous.current;
    const was = before.matches[current];
    let next = 0;
    if (before.query === query && was) {
      const own = matches.flatMap((match, index) => (match.record === was.record ? [index] : []));
      next =
        own[Math.min(was.nth, own.length - 1)] ??
        Math.min(current, Math.max(0, matches.length - 1));
    }
    previous.current = { matches, query };
    setCurrent(next);
    select(matches[next]);
  }, [matches, query, current]);
  const reveal = useEffectEvent(onReveal);
  // Only drawn text needs DOM ranges. The complete count comes from data.
  const highlight = useEffectEvent(() => {
    const root = within.current;
    if (!root) return;
    const drawn = matchesIn(root, query);
    const selected = matches[current];
    const own = selected
      ? drawn.filter((match) => {
          const holder = match.range.startContainer.parentElement?.closest("[data-row]");
          return (
            holder?.getAttribute("data-row") === selected.row && match.record === selected.record
          );
        })
      : [];
    const now = own[selected?.nth ?? 0];
    const page = highlights();
    if (page) {
      page.set(FOUND, new Highlight(...drawn.map((match) => match.range)));
      if (now) page.set(CURRENT, new Highlight(now.range));
      else page.delete(CURRENT);
    }
    if (now) reveal(now.range);
  });
  useLayoutEffect(() => {
    highlight();
  }, [matches, current]);
  useEffect(() => {
    const root = within.current;
    if (!root) return;
    const changes = new MutationObserver(() => highlight());
    changes.observe(root, { childList: true, subtree: true, characterData: true });
    return () => changes.disconnect();
  }, [within]);
  useEffect(
    () => () => {
      highlights()?.delete(FOUND);
      highlights()?.delete(CURRENT);
    },
    [],
  );
  // Under a finger the field keeps the focus, and with it the keyboard.
  const finger = useFinger();
  const keepField = (event: MouseEvent) => {
    if (finger) event.preventDefault();
  };
  const go = (by: 1 | -1) => {
    if (!matches.length) return;
    const next = (current + by + matches.length) % matches.length;
    setCurrent(next);
    select(matches[next]);
  };
  return (
    <search className="matter-conversation conversation-find" aria-label="Find in conversation">
      <input
        ref={field}
        className="conversation-find-field"
        type="search"
        aria-label="Find in conversation"
        aria-describedby={status}
        placeholder="Find"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            go(event.shiftKey ? -1 : 1);
          } else if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          }
        }}
      />
      <span id={status} className="conversation-find-count" role="status">
        {query.trim()
          ? matches.length
            ? `${current + 1} of ${matches.length}${effectiveRest ? "+" : ""}`
            : effectiveRest === "loading"
              ? "Searching…"
              : effectiveRest
                ? "No matches loaded"
                : "No matches"
          : ""}
      </span>
      <Tooltip label="Previous match">
        <button
          type="button"
          className="conversation-find-button"
          disabled={!matches.length}
          onMouseDown={keepField}
          onClick={() => go(-1)}
        >
          <Icon name="chevronUp" className="conversation-find-glyph" />
        </button>
      </Tooltip>
      <Tooltip label="Next match">
        <button
          type="button"
          className="conversation-find-button"
          disabled={!matches.length}
          onMouseDown={keepField}
          onClick={() => go(1)}
        >
          <Icon name="chevronDown" className="conversation-find-glyph" />
        </button>
      </Tooltip>
      <Tooltip label="Close find">
        <button type="button" className="conversation-find-button" onClick={onClose}>
          <Icon name="close" className="conversation-find-glyph" />
        </button>
      </Tooltip>
    </search>
  );
}
