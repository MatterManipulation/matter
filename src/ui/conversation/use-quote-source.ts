import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { AgentEntry } from "../../sdk/agent-entries.ts";
import { ROWS_SHOWN } from "./drawing.ts";
import { type EarlierRead, NONE, rowsHeld } from "./earlier.ts";
import { rowsOf } from "./flow.ts";
import type { Row } from "./flow-types.ts";
import { revealed, subagentHolding } from "./subagent-reading.ts";
import { holds, NO_JUMP } from "./transcript-context.tsx";
import { TranscriptActionsContext } from "./turn-actions.tsx";
export function useQuoteSource({
  entries,
  structure,
  quarkTools,
  rows,
  earlier,
  from,
  to,
  calm,
  setFirst,
  scroller,
  bringIntoView,
}: {
  entries: readonly AgentEntry[];
  structure: readonly AgentEntry[];
  quarkTools: Parameters<typeof rowsOf>[1];
  rows: readonly Row[];
  earlier: EarlierRead | undefined;
  from: number;
  to: number;
  calm: RefObject<boolean>;
  setFirst: Dispatch<SetStateAction<string | undefined>>;
  scroller: RefObject<HTMLDivElement | null>;
  bringIntoView(element: HTMLElement, holder: HTMLElement): void;
}) {
  const { openSubagent } = useContext(TranscriptActionsContext);
  /** A sent quote's source the person asked to see, opened and brought into view. */
  const [jump, setJump] = useState<{ entry: string; at: number }>();
  const reveal = useMemo(
    () => (jump ? revealed(entries, jump.entry) : NO_JUMP.calls),
    [entries, jump],
  );
  // With no jump asked for, the same empty one: every fold and call reads it.
  const asked = useMemo(() => (jump ? { calls: reveal, at: jump.at } : NO_JUMP), [reveal, jump]);
  const jumped = useRef<number>(undefined);
  // A record asked for, in a row not drawn yet, draws from there.
  const jumpRow =
    jump && jumped.current !== jump.at ? rows.findIndex((row) => holds(row, reveal)) : -1;
  if (jumpRow >= 0 && (jumpRow < from || (jumpRow >= to && jumpRow < rows.length - ROWS_SHOWN))) {
    calm.current = true;
    setFirst(rows[jumpRow]?.key);
  }
  const { load, older } = earlier ?? {};
  /** A source that was in an earlier part, once it is held. */
  const [loaded, setLoaded] = useState<string>();
  const showSource = useCallback(
    (entry: string): boolean | Promise<boolean> => {
      // Source membership depends on records and their ownership, never streamed words.
      const all = rowsOf(structure, quarkTools);
      if (!rowsHeld(all, older ?? NONE).some((row) => holds(row, new Set([entry])))) {
        if (!load) return false;
        return load(entry).then((found) => {
          if (found) setLoaded(entry);
          return found;
        });
      }
      // A subagent's words read in its own view, not the chat.
      const subagent = subagentHolding(structure, entry);
      if (subagent !== undefined && openSubagent) {
        openSubagent(subagent);
        return true;
      }
      setJump((asked) => ({ entry, at: Math.max(Date.now(), (asked?.at ?? 0) + 1) }));
      return true;
    },
    [openSubagent, structure, quarkTools, load, older],
  );
  useEffect(() => {
    if (loaded === undefined) return;
    setLoaded(undefined);
    void showSource(loaded);
  }, [loaded, showSource]);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !jump || jumped.current === jump.at) return;
    const holder = element.querySelector<HTMLElement>(`[data-entry="${CSS.escape(jump.entry)}"]`);
    if (!holder) return;
    jumped.current = jump.at;
    bringIntoView(element, holder);
  });
  return { asked, showSource };
}
