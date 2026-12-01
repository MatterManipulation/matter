// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/ComposerPendingUserInputPanel.tsx
import { type ReactNode, useContext, useId, useMemo, useState } from "react";
import type { ConversationAddress } from "../../sdk/conversations.ts";
import { ApprovalOptions } from "./ApprovalOptions.tsx";
import { askedWhat } from "./asked-what.ts";
import { Diff, keyed } from "./Diff.tsx";
import { editPatches } from "./edit-patches.ts";
import { ConversationHostContext } from "./host.ts";
import { Chevron, StepIcon } from "./marks.tsx";
import { targetPath } from "./target-path.ts";
import { stepOf } from "./tool-steps.ts";
import type {
  ConversationApproval as ApprovalView,
  ConversationTool as ToolEntry,
} from "./types.ts";

/** The panel's top line: what is asked, whose it is (and, beside a call's
 * own line, whose tool and which), and how many wait. A narrow panel keeps
 * the title whole and puts whose under it. */
export function Head({
  icon,
  title,
  about,
  tool,
  whose,
  count,
}: {
  icon?: ReactNode;
  title: ReactNode;
  about?: string;
  /** Whose tool and which, beside a call's own line: always whole on screen,
   * so the line is never read apart from the tool it is about. */
  tool?: string | undefined;
  whose?: string | undefined;
  count: number;
}) {
  return (
    <header className="conversation-pending-head">
      {icon}
      <span id={about} className="conversation-pending-title">
        {title}
      </span>
      {tool && <span className="conversation-pending-tool">{tool}</span>}
      {whose && (
        <span className="conversation-pending-whose" title={whose}>
          {whose}
        </span>
      )}
      {count > 1 && <span className="conversation-pending-count">1 of {count}</span>}
    </header>
  );
}

/** What an agent asks to do, said as what it is and the exact thing, with
 * its engine's options at the row's end. */
export function ApprovalPending({
  approval,
  step,
  whose,
  count,
  armed,
  answer,
  folder,
  later,
  conversation,
}: {
  approval: ApprovalView;
  /** The conversation whose agent asks it, which keeps an answer lost on the way. */
  conversation?: ConversationAddress | undefined;
  step: ToolEntry | undefined;
  whose: string | undefined;
  count: number;
  armed: boolean;
  answer(option: string, note?: string): Promise<boolean>;
  folder: string | undefined;
  /** Where it can be put away, as the mark's card can: first in its row. */
  later?: ReactNode;
}) {
  const host = useContext(ConversationHostContext);
  const quarkTools = host?.quarks?.tool;
  const what = askedWhat(approval, step, quarkTools, folder);
  const { owner } = stepOf(step ?? approval, quarkTools);
  const about = useId();
  const [details, setDetails] = useState(false);
  // What the request carries beyond what the panel shows: an edit's patch, what a quark's call takes.
  const carried = approval.input ?? step?.input;
  const edit = (step?.toolKind ?? approval.toolKind) === "edit";
  const diffs = useMemo(
    () =>
      (approval.diffs ?? step?.diffs ?? []).map((diff) => ({
        ...diff,
        path: targetPath(diff.path, folder).full,
      })),
    [approval.diffs, step?.diffs, folder],
  );
  const patches = useMemo(
    () =>
      !edit || diffs.length
        ? []
        : editPatches(carried).map((patch) => ({
            ...patch,
            path: targetPath(patch.path, folder).full,
          })),
    [edit, diffs.length, carried, folder],
  );
  const exact =
    edit && what.exact
      ? what.exact
          .split("\n")
          .map((path) => targetPath(path, folder).short)
          .join(", ")
      : what.exact;
  const full =
    edit && what.exact
      ? what.exact
          .split("\n")
          .map((path) => targetPath(path, folder).full)
          .join("\n")
      : undefined;
  const input = carried !== undefined && carried.trim() !== what.exact ? carried : undefined;
  const opens = diffs.length > 0 || input !== undefined || full !== undefined;
  return (
    <>
      <Head
        icon={<StepIcon owner={owner} kind={step?.toolKind ?? approval.toolKind} />}
        about={about}
        title={
          <>
            {what.title}
            {what.outside && (
              <>
                {" "}
                <code className="conversation-pending-folder" title={what.outside.path}>
                  {what.outside.name}
                </code>
              </>
            )}
          </>
        }
        tool={what.aside}
        whose={whose}
        count={count}
      />
      {what.named && <p className="conversation-pending-named">{what.named}</p>}
      {exact && (
        <pre className="conversation-pending-exact" data-path={edit ? "" : undefined} title={full}>
          {edit ? <bdi>{exact}</bdi> : exact}
        </pre>
      )}
      {details && (
        <div className="conversation-tool-body">
          {full && !diffs.length && !patches.length && <pre>{full}</pre>}
          {keyed(diffs, (diff) => diff.path).map(({ key, item }) => (
            <Diff key={key} diff={item} />
          ))}
          {keyed(patches, (patch) => patch.path).map(({ key, item }) => (
            <Diff key={key} patch={item} />
          ))}
          {/* An edit reads best as its diff; its raw input says the same again. */}
          {input !== undefined && !diffs.length && !patches.length && <pre>{input}</pre>}
        </div>
      )}
      <ApprovalOptions
        approval={approval}
        about={about}
        answer={answer}
        armed={armed}
        conversation={conversation}
        aside={
          <>
            {later}
            {opens && (
              <button
                type="button"
                className="conversation-details"
                aria-expanded={details}
                onClick={() => setDetails(!details)}
              >
                Details <Chevron direction="right" />
              </button>
            )}
          </>
        }
      />
    </>
  );
}
