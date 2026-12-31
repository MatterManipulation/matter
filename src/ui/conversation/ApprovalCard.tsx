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

/** What an approval asks, in the words that title it: with the folder it
 * reaches outside of, where it does. */
function AskedTitle({ what }: { what: ReturnType<typeof askedWhat> }) {
  return (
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
  );
}

/** An approval's title on a card that says the rest under it: a command it
 * shows whole is asked about, anything else is named as the panel names it. */
export function ApprovalTitle({ approval }: { approval: ApprovalView }) {
  const quarkTools = useContext(ConversationHostContext)?.quarks?.tool;
  const what = askedWhat(approval, undefined, quarkTools);
  const command = approval.toolKind === "execute" && what.exact && !what.outside && !approval.mcp;
  return command ? "Run this command?" : <AskedTitle what={what} />;
}

/** What an approval asks and all it carries, for whatever draws it: the exact
 * thing (`exact`; an edit's files by their short names, `full` whole), an
 * edit's changes, and what else the call takes (`input`). */
export function useApprovalFacts({
  approval,
  step,
  folder,
  alone,
}: {
  approval: ApprovalView;
  step: ToolEntry | undefined;
  folder: string | undefined;
  /** On a card away from its conversation, where nothing else says what a call
   * takes: that is the exact thing then. */
  alone: boolean;
}) {
  const quarkTools = useContext(ConversationHostContext)?.quarks?.tool;
  const what = askedWhat(approval, step, quarkTools, folder);
  const { owner } = stepOf(step ?? approval, quarkTools);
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
  const taken = alone && !what.aside && !edit ? carried?.trim() : undefined;
  const exact =
    edit && what.exact
      ? what.exact
          .split("\n")
          .map((path) => targetPath(path, folder).short)
          .join(", ")
      : (what.exact ?? taken);
  const full = edit ? what.exact : undefined;
  const input = carried !== undefined && carried.trim() !== exact ? carried : undefined;
  return { what, owner, edit, exact, full, diffs, patches, input };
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
  titledBy,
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
  /** The ID of the title a card of its own already says it under
   * (`ApprovalTitle`): what is asked isn't said again here. */
  titledBy?: string;
}) {
  const { what, owner, edit, exact, full, diffs, patches, input } = useApprovalFacts({
    approval,
    step,
    folder,
    alone: titledBy !== undefined,
  });
  const own = useId();
  const about = titledBy ?? own;
  const [details, setDetails] = useState(false);
  const opens = diffs.length > 0 || input !== undefined || full !== undefined;
  return (
    <>
      {titledBy === undefined ? (
        <Head
          icon={<StepIcon owner={owner} kind={step?.toolKind ?? approval.toolKind} />}
          about={about}
          title={<AskedTitle what={what} />}
          tool={what.aside}
          whose={whose}
          count={count}
        />
      ) : (
        what.aside && <p className="conversation-pending-named">{what.aside}</p>
      )}
      {what.named && <p className="conversation-pending-named">{what.named}</p>}
      {exact && (
        <pre
          className="conversation-pending-exact"
          data-path={edit ? "" : undefined}
          data-lines={exact.includes("\n") || undefined}
          title={full}
        >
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
        carded={titledBy !== undefined}
        conversation={conversation}
        aside={
          opens && (
            <button
              type="button"
              className="conversation-details"
              aria-expanded={details}
              onClick={() => setDetails(!details)}
            >
              Details <Chevron direction="right" />
            </button>
          )
        }
      />
    </>
  );
}
