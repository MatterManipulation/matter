// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/MessagesTimeline.tsx
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { HelperConversation } from "../../sdk/conversations.ts";
import { useEscapeToClose } from "../escape-stack.ts";
import { ConversationAt } from "./AgentConversation.tsx";
import { ComputerBoundary } from "./computer-boundary.tsx";
import type { ToolPart } from "./flow-types.ts";
import { ConversationHostContext } from "./host.ts";
import { useRunsLine } from "./runs-line.ts";
import { SubagentIcon } from "./SubagentRows.tsx";
import { stepOf } from "./tool-steps.ts";
import {
  INITIAL_SUBAGENT_LIST,
  type SubagentStarter,
  SubagentStarterContext,
  WorkStrip,
} from "./WorkStrip.tsx";

const NO_PARTS: readonly ToolPart[] = [];

/** Tells an outer helper view when another helper opens inside it, so only
 * the innermost helper's one-line head shows. */
const HelperNested = createContext<{ nest(open: boolean): void } | null>(null);

/**
 * A helper, opened from its row: its own conversation in its parent's
 * column, with its message box, under a plain one-line head with its name
 * alone. Its starter sits as the first row of its Subagents bar above the
 * box, and returns to it. A helper's own helper opens inside its view, whose
 * head gives way to its own. Its box changes its model, effort and mode, the
 * mode the person picks being its mode whatever its tree's; its engine stays
 * as its agent started it.
 */
export function HelperView({
  part,
  shows,
  starterRole,
  covered,
  onOpenLink,
  onBack,
  above,
  elsewhere,
  ended,
}: {
  part: ToolPart;
  /** Its conversation, by its address; or why it can't open here, said in its place. */
  shows: { readonly address: HelperConversation } | { readonly instead: string };
  /** What goes under its head, above its conversation: its computer's away line. */
  above?: ReactNode;
  /** Its conversation is another computer's, drawn inside this one's
   * (`ComputerBoundary`); its head is this computer's row. */
  elsewhere?: true;
  /** It ended and takes nothing written in its column (`ConversationAt`). */
  ended?: { readonly line: string; readonly gone: string };
  /** "Lead" when the conversation's own agent started it, or the starting subagent's name. */
  starterRole: string;
  covered: boolean;
  onOpenLink(url: string): void | Promise<void>;
  onBack(): void;
}) {
  const { call } = part;
  const host = useContext(ConversationHostContext);
  const label = stepOf(call, host?.quarks?.tool).label;
  const runs = call.subagent?.runs;
  const runsLine = useRunsLine(runs);
  const back = useRef<HTMLButtonElement>(null);
  const [section, setSection] = useState<HTMLElement | null>(null);
  const [insteadListState, setInsteadListState] = useState(INITIAL_SUBAGENT_LIST);
  const outer = useContext(HelperNested);
  const [nested, setNested] = useState(0);
  const nesting = useMemo(
    () => ({ nest: (open: boolean) => setNested((now) => now + (open ? 1 : -1)) }),
    [],
  );
  useLayoutEffect(() => {
    outer?.nest(true);
    return () => outer?.nest(false);
  }, [outer]);
  useEscapeToClose(onBack, !covered, () => section);
  useLayoutEffect(() => back.current?.focus({ preventScroll: true }), []);
  // Shown at the end of the starter's row when the view has no live message box bar.
  const runsNode =
    runs || runsLine ? (
      <>
        <SubagentIcon call={call} />
        {runsLine && (
          <span className="conversation-subagent-runs" title={runsLine}>
            {runsLine}
          </span>
        )}
      </>
    ) : undefined;
  const starter: SubagentStarter = {
    role: starterRole,
    ...(runsNode ? { runs: runsNode } : {}),
    ref: back,
    open: onBack,
  };
  const conversation = (address: HelperConversation) => (
    <SubagentStarterContext.Provider value={starter}>
      <ConversationAt
        at={address}
        name={label}
        label={`Helper: ${label}`}
        boxLabel={`Message ${label}`}
        onOpenLink={onOpenLink}
        {...(ended ? { ended } : {})}
      />
    </SubagentStarterContext.Provider>
  );
  return (
    <section
      ref={setSection}
      className="matter-conversation conversation conversation-subagent-view conversation-helper-view"
      aria-label={`Helper: ${label}`}
      aria-hidden={covered ? true : undefined}
      inert={covered ? true : undefined}
      // A press on its words leaves the focus in it, where Escape goes back.
      tabIndex={-1}
      data-covered={covered ? "" : undefined}
      onMouseDown={(event) => {
        if (event.button === 3) event.preventDefault();
      }}
      onAuxClick={(event) => {
        if (event.button !== 3) return;
        event.preventDefault();
        onBack();
      }}
    >
      <header className="conversation-subagent-head" hidden={nested > 0}>
        <h2 className="conversation-subagent-title" title={label}>
          {label}
        </h2>
        {above}
      </header>
      <HelperNested.Provider value={nesting}>
        {"address" in shows ? (
          elsewhere ? (
            <ComputerBoundary>{conversation(shows.address)}</ComputerBoundary>
          ) : (
            conversation(shows.address)
          )
        ) : (
          <>
            <p className="conversation-helper-instead" role="status">
              {shows.instead}
            </p>
            <div className="conversation-dock">
              <WorkStrip
                parts={NO_PARTS}
                list={{ state: insteadListState, setState: setInsteadListState }}
                starter={starter}
              />
            </div>
          </>
        )}
      </HelperNested.Provider>
    </section>
  );
}
