import { Button, ConfirmModal, Icon, ProblemNotice } from "@matter/ui";
import { ConversationMarkdown, DocumentImage, HighlightedCode, OpenPath } from "@matter/ui/host";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type {
  SkillDocument,
  SkillEntry,
  SkillSource,
  SkillsBridge,
} from "../../contract/skills.ts";
import { fileUrl } from "../../sdk/disk.ts";
import { type Problem, problemOf } from "../../sdk/errors.ts";
import { WaitingLine } from "../../ui/waiting.tsx";
import { useComputerId, useConnection } from "../shell/connection.tsx";
import { PageActions } from "./Setting.tsx";
import { SkillEditor } from "./SkillEditor.tsx";
import { folderOf } from "./skill-files.ts";
import { useSkillDraft } from "./use-skill-draft.ts";

interface Props {
  skills: Pick<SkillsBridge, "file" | "save">;
  source: SkillSource;
  revision: string | undefined;
  entries: readonly SkillEntry[];
  /** Beside when agents use the skill. */
  aside?: ReactNode;
  onOpen(path: string): void;
  path: string;
  openExternal(url: string): void;
  onSaved(): void;
  onBusy(busy: boolean): void;
}

/** The code of a save refused because the file is no longer as it was read. */
const CHANGED = "SKILL_FILE_CHANGED";

/** The workspace keys this by skill and path. A late answer after navigation
 * belongs only to the old view. */
export function SkillDocumentView(props: Props) {
  const { skills, source, path, revision, entries, onOpen, openExternal } = props;
  // A read started before the first keystroke must never replace a draft.
  const edits = useRef(0);
  const dirty = useRef(false);
  const [document, setDocument] = useState<SkillDocument>();
  const [problem, setProblem] = useState<Problem>();
  const [attempt, retry] = useState(0);
  const read = useEffectEvent(() => skills.file(source, path));
  useEffect(() => {
    if (dirty.current) return;
    const generation = edits.current;
    let current = true;
    setProblem(undefined);
    read().then(
      (result) => current && generation === edits.current && setDocument(result),
      (cause) => current && generation === edits.current && setProblem(problemOf(cause)),
    );
    return () => {
      current = false;
    };
  }, [attempt, revision]);
  const reload = () => {
    setProblem(undefined);
    setDocument(undefined);
    retry((i) => i + 1);
  };
  if (problem)
    return (
      <div>
        <ProblemNotice problem={problem} />
        <Button size="sm" onClick={reload}>
          Try again
        </Button>
      </div>
    );
  if (!document) return <WaitingLine>Reading file…</WaitingLine>;
  function localFile(link: string) {
    if (/^[a-z][a-z0-9+.-]*:|^[/\\]/i.test(link)) return;
    try {
      link = decodeURI(link);
    } catch {
      return;
    }
    const parts = folderOf(path).split("/").filter(Boolean);
    for (const part of link.split(/[?#]/, 1)[0]?.split("/") ?? []) {
      if (part === "..") {
        if (!parts.pop()) return;
      } else if (part && part !== ".") parts.push(part);
    }
    const resolved = parts.join("/");
    return entries.find((entry) => entry.kind === "file" && entry.path === resolved);
  }
  function follow(link: string) {
    if (/^https?:\/\//i.test(link)) return openExternal(link);
    const match = localFile(link);
    if (match) onOpen(match.path);
  }
  function image(link: string) {
    const entry = localFile(link);
    if (!entry) return;
    return {
      key: entry.revision,
      read: async () => {
        const result = await skills.file(source, entry.path);
        return result.kind === "image" ? result.content : undefined;
      },
    };
  }
  return (
    <DocumentImage.Provider value={image}>
      <OpenPath.Provider value={(file) => follow(file.path)}>
        <Opened
          {...props}
          initial={document}
          reload={reload}
          openExternal={follow}
          onBusy={(busy) => {
            edits.current++;
            dirty.current = busy;
            props.onBusy(busy);
          }}
        />
      </OpenPath.Provider>
    </DocumentImage.Provider>
  );
}

function Contents({
  doc,
  path,
  openExternal,
}: {
  doc: SkillDocument;
  path: string;
  openExternal(url: string): void;
}) {
  const { kind, content } = doc;
  const connection = useConnection();
  switch (kind) {
    case "markdown":
      return (
        <div className="skill-body skill-reading">
          {content ? (
            <ConversationMarkdown text={content} onOpenLink={openExternal} />
          ) : (
            <p className="skill-quiet">This file is empty.</p>
          )}
        </div>
      );
    case "text":
      return <pre className="skill-plain">{content}</pre>;
    case "script":
      return (
        <div className="matter-conversation conversation-code skill-script">
          <HighlightedCode language={doc.language} code={content} complete />
        </div>
      );
    case "image":
      return <img className="skill-picture" src={content} alt={path} />;
    case "pdf":
      return connection ? (
        <iframe
          className="skill-pdf"
          title={path}
          src={`${fileUrl(connection.matter.served.files, content)}#toolbar=0`}
        />
      ) : null;
    case "binary":
      return <p className="skill-body">Matter can’t preview this file type.</p>;
  }
}

function Opened({
  initial,
  skills,
  path,
  source,
  aside,
  openExternal,
  onSaved,
  onBusy,
  reload,
}: Props & { initial: SkillDocument; reload(): void }) {
  const editable =
    source.kind === "personal" && (initial.kind === "markdown" || initial.kind === "text");
  const computer = useComputerId();
  const recoveryKey =
    editable && computer
      ? JSON.stringify([computer, ...(source.only ? [source.only] : []), source.name, path])
      : undefined;
  const editButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const [discarding, confirmDiscard] = useState(false);
  const [finishing, finish] = useState(false);
  const { document, problem, busy, change, flush, keepMine, discard, recovered } = useSkillDraft(
    initial,
    recoveryKey,
    skills,
    source,
    path,
    onBusy,
    onSaved,
  );
  // One with nothing in it yet, as a new skill or file, opens for writing.
  const [editing, setEditing] = useState(recovered || (editable && initial.content === ""));
  const reportBusy = useEffectEvent(onBusy);
  useLayoutEffect(() => {
    if (recovered) reportBusy(true);
    return () => reportBusy(false);
  }, [recovered]);
  useLayoutEffect(() => {
    if (!editing && returnFocus.current) {
      editButton.current?.focus({ preventScroll: true });
      returnFocus.current = false;
    }
  }, [editing]);
  async function done() {
    finish(true);
    if (await flush()) {
      returnFocus.current = true;
      setEditing(false);
    }
    finish(false);
  }
  return (
    <div className="skill-document">
      <PageActions>
        <div className="skill-document-actions">
          {editing ? (
            <>
              <span role="status" data-unsaved={!!problem || undefined}>
                {problem ? "Unsaved" : busy ? "Saving…" : "Saved"}
              </span>
              <Button size="sm" variant="primary" busy={finishing} onClick={done}>
                Done
              </Button>
            </>
          ) : editable ? (
            <Button
              ref={editButton}
              size="sm"
              icon={<Icon name="pencil" />}
              onClick={() => setEditing(true)}
            >
              Edit
            </Button>
          ) : (
            <span>Read only</span>
          )}
        </div>
      </PageActions>
      {problem && (
        <div className="skill-save-error">
          {problem.code === CHANGED ? (
            <>
              <p>This file changed somewhere else while you were editing it.</p>
              <Button size="sm" onClick={() => void keepMine()}>
                Keep mine
              </Button>
            </>
          ) : (
            <>
              <ProblemNotice problem={problem} />
              <Button size="sm" onClick={() => void flush()}>
                Try again
              </Button>
            </>
          )}
          <Button size="sm" variant="ghost" onClick={() => confirmDiscard(true)}>
            Discard changes
          </Button>
        </div>
      )}
      {discarding && (
        <ConfirmModal
          title="Discard unsaved changes?"
          body="This will reopen the file as it is on disk."
          destructive
          confirmLabel="Discard"
          onCancel={() => confirmDiscard(false)}
          onConfirm={() => {
            discard();
            onBusy(false);
            setEditing(false);
            reload();
          }}
        />
      )}
      {editing ? (
        <SkillEditor
          save={() => {
            if (!discarding) void flush();
          }}
          markdown={document.kind === "markdown"}
          path={path}
          description={document.description}
          changeDescription={(description) => change({ ...document, description })}
          text={document.content}
          change={(content) => change({ ...document, content })}
          openExternal={openExternal}
        />
      ) : (
        <div className="skill-reader">
          {(document.description || aside) && (
            <div className="skill-purpose">
              {document.description && (
                <div>
                  <strong>When to use</strong>
                  <p>{document.description}</p>
                </div>
              )}
              {aside}
            </div>
          )}
          <Contents doc={document} path={path} openExternal={openExternal} />
        </div>
      )}
    </div>
  );
}
