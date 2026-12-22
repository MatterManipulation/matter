import {
  ActionMenu,
  Button,
  ConfirmModal,
  Icon,
  type MenuGroups,
  ProblemNotice,
  useActionMenu,
  useCompact,
  useSidebar,
} from "@matter/ui";
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type {
  SkillChange,
  SkillSource,
  SkillsBridge,
  SkillsSyncView,
  YourSkill,
} from "../../contract/skills.ts";
import { AGENT_ENGINE_NAMES, type AgentEngine } from "../../sdk/agents.ts";
import type { QuarkDescriptor } from "../../sdk/contracts.ts";
import { type Problem, problemOf } from "../../sdk/errors.ts";
import { skillTitle } from "../../sdk/skill-file.ts";
import { WaitingLine } from "../../ui/waiting.tsx";
import { OnlyHere } from "./OnlyHere.tsx";
import { HeldWhileAway, PageActions } from "./Setting.tsx";
import { SkillDocumentView } from "./SkillDocumentView.tsx";
import { type SkillFileEdits, SkillFiles } from "./SkillFiles.tsx";
import { SkillForm } from "./SkillForm.tsx";
import { sharingNote } from "./SkillSharing.tsx";
import { isWithin, rebased, SKILL_FILE, withType } from "./skill-files.ts";
import { personalSkill, SkillPanel, USE_WITH_ALL } from "./skill-parts.tsx";
import { useReading } from "./use-reading.ts";

/** What both skill pages take. */
interface Opened {
  readonly skills: SkillsBridge;
  /** The file it shows. */
  readonly path: string;
  onOpen(path: string): void;
  openExternal(url: string): void;
}

/** A skill's page: the opened file, and the tree of them all in the panel
 * after it, when there is more than one. */
function SkillWorkspace({
  skills,
  source,
  seen,
  path,
  edits,
  notes,
  aside,
  problem,
  actions,
  onOpen,
  openExternal,
  onSaved,
  onBusy,
}: Opened & {
  source: SkillSource;
  /** The skill as last read: its files are read again with it. */
  seen: unknown;
  edits?: SkillFileEdits;
  notes?: ReactNode;
  /** Beside when agents use the skill, on its instructions. */
  aside?: ReactNode;
  problem?: Problem | undefined;
  actions?: ReactNode;
  onSaved(): void;
  onBusy(busy: boolean): void;
}) {
  const workspace = useRef<HTMLDivElement>(null);
  const only = source.kind === "personal" ? source.only : undefined;
  const [tree, readTree] = useReading(
    // biome-ignore lint/correctness/useExhaustiveDependencies: the page is keyed by the skill's name, and given to all agents it moves.
    useCallback(() => skills.tree(source), [skills, only]),
  );
  // Read again with the skill.
  useEffect(readTree, [readTree, seen]);
  // A file opens at its top, however far the last one was scrolled.
  useLayoutEffect(() => {
    const page = workspace.current?.closest(".settings-content");
    if (page) page.scrollTop = 0;
  }, [path]);

  const several = tree.state === "read" && tree.value.length > 1;
  const panel = useContext(SkillPanel);
  const sidebar = useSidebar();
  const compact = useCompact();
  const showPanel = panel?.show;
  useLayoutEffect(() => {
    if (!several) return;
    showPanel?.(true);
    return () => showPanel?.(false);
  }, [several, showPanel]);

  if (tree.state === "reading") return <WaitingLine>Reading it…</WaitingLine>;
  const entries = tree.state === "read" ? tree.value : [];
  const files = (
    <HeldWhileAway>
      <SkillFiles
        entries={entries}
        path={path}
        edits={edits}
        onOpen={(next) => {
          panel?.picked();
          if (next !== path) onOpen(next);
        }}
      />
    </HeldWhileAway>
  );
  return (
    <div ref={workspace} className="skill-workspace">
      <PageActions>
        {/* A phone has no button for the panel in view. */}
        {several && compact && sidebar.endPanelCollapsed && (
          <Button size="sm" variant="ghost" onClick={sidebar.showEndPanel}>
            Files
          </Button>
        )}
        {actions}
      </PageActions>
      {several && panel?.place && createPortal(files, panel.place)}
      {(notes || problem || tree.state === "failed") && (
        <div className="skill-notes">
          {notes}
          <ProblemNotice problem={problem} />
          {tree.state === "failed" && (
            <div className="skill-notes-failed">
              <ProblemNotice problem={tree.problem} />
              <Button size="sm" onClick={readTree}>
                Try again
              </Button>
            </div>
          )}
        </div>
      )}
      <SkillDocumentView
        key={path}
        skills={skills}
        source={source}
        path={path}
        revision={entries.find((entry) => entry.path === path)?.revision}
        entries={entries}
        aside={path === SKILL_FILE && aside}
        onOpen={onOpen}
        openExternal={openExternal}
        onSaved={onSaved}
        onBusy={onBusy}
      />
    </div>
  );
}

const nothing = () => {};

/** A skill of a quark the person has, to read: what it tells agents, and the
 * quark it comes with, a press from that quark's page. */
export function QuarkSkillPage({
  quark,
  skill,
  onOpenQuark,
  ...opened
}: Opened & {
  quark: QuarkDescriptor;
  skill: string;
  onOpenQuark(quarkId: string): void;
}) {
  const { id, title } = quark.manifest;
  return (
    <SkillWorkspace
      {...opened}
      source={{ kind: "quark", quark: id, name: skill }}
      seen={quark.revision}
      notes={
        <p className="skill-note">
          Comes with{" "}
          <button type="button" className="skill-note-link" onClick={() => onOpenQuark(id)}>
            {title}
          </button>{" "}
          and changes when {title} updates.
        </p>
      }
      onSaved={nothing}
      onBusy={nothing}
    />
  );
}

/** One of the person's own skills: its files, to read and change, and the
 * skill itself to rename, change with an agent, show on the computer or
 * remove, after a confirmation, as the person saw it. One that is `only` one
 * agent's can also be given to all of them. */
export function YourSkillPage({
  skill,
  only,
  sharing,
  others,
  onTheComputer,
  busy,
  onBusy,
  onChanged,
  onRenamed,
  onRemoved,
  onGiven,
  onAsk,
  onShowFiles,
  ...opened
}: Opened & {
  skill: YourSkill;
  only: AgentEngine | undefined;
  sharing: SkillsSyncView | undefined;
  /** The person has other computers. */
  others: boolean;
  /** Show in folder acts on the computer's own desktop: only there. */
  onTheComputer: boolean;
  /** The opened file holds what isn't saved yet. */
  busy: boolean;
  onBusy(busy: boolean): void;
  /** Its files may have changed: the skills are read again. */
  onChanged(): void;
  onRenamed(name: string): void;
  onRemoved(): void;
  /** It is every agent's now. */
  onGiven(): void;
  /** Asks an agent to change it. */
  onAsk(): void;
  onShowFiles(): void;
}) {
  const { skills, path, onOpen } = opened;
  const { endPanelCollapsed } = useSidebar();
  const compact = useCompact();
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const [renaming, setRenaming] = useState(false);
  const [removing, setRemoving] = useState<YourSkill>();
  /** A new file is being named in a dialog: the tree isn't in view. */
  const [creating, setCreating] = useState(false);
  // An act that ends after the person left the page takes them nowhere.
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const source = personalSkill({ name: skill.name, ...(only ? { only } : {}) });
  /** One act on the skill: `done` follows it, and a refusal shows. */
  const run = async (act: () => Promise<void>, done?: () => void) => {
    setWorking(true);
    setProblem(undefined);
    try {
      await act();
      if (here.current) done?.();
      return true;
    } catch (cause) {
      setProblem(problemOf(cause));
      return false;
    } finally {
      setWorking(false);
      onChanged();
    }
  };
  /** A refusal shows in the dialog that asked, which stays open. */
  const change = async (action: SkillChange) => {
    try {
      await skills.change(source, action);
    } finally {
      onChanged();
    }
  };

  const title = skillTitle(skill.name);
  // One agent's own takes no part in sharing.
  const note = only ? undefined : sharingNote(sharing, skill.name);
  const shared =
    !only &&
    sharing?.ok === true &&
    sharing.enabled &&
    !sharing.heldBack.some((held) => held.name === skill.name);
  const edits: SkillFileEdits = {
    working,
    unsaved: busy,
    shared,
    add: (kind, at) =>
      run(
        () => skills.change(source, { kind, path: at }),
        () => kind === "file" && onOpen(at),
      ),
    move: (entry, to) =>
      run(
        () =>
          skills.change(source, {
            kind: "move",
            path: entry.path,
            to,
            revision: entry.revision,
          }),
        () => isWithin(path, entry.path) && onOpen(rebased(path, entry.path, to)),
      ),
    remove: (entry) =>
      run(
        () =>
          skills.change(source, {
            kind: "remove",
            path: entry.path,
            revision: entry.revision,
          }),
        () => isWithin(path, entry.path) && onOpen(SKILL_FILE),
      ),
  };
  const losing = only ? `${AGENT_ENGINE_NAMES[only]} no longer gets it` : "Agents no longer get it";
  const giveToAll = (engine: AgentEngine) =>
    void run(async () => {
      const { name, revision } = skill;
      const [kept] = await skills.giveToAll(engine, [{ name, revision }]);
      if (kept) throw kept.problem;
    }, onGiven);
  const menu = useActionMenu({ disabled: working });
  const unsaved = busy ? "Finish your change first." : false;
  const groups: MenuGroups = [
    [
      ...(endPanelCollapsed ? [{ label: "New file…", onSelect: () => setCreating(true) }] : []),
      ...(only
        ? [{ label: USE_WITH_ALL, disabled: unsaved, onSelect: () => giveToAll(only) }]
        : []),
      ...(compact ? [{ label: "Change with an agent", onSelect: onAsk }] : []),
      { label: "Rename…", disabled: unsaved, onSelect: () => setRenaming(true) },
      ...(onTheComputer ? [{ label: "Show in folder", onSelect: onShowFiles }] : []),
    ],
    [
      {
        label: "Remove skill…",
        danger: true,
        disabled: unsaved,
        onSelect: () => setRemoving(skill),
      },
    ],
  ];
  return (
    <>
      <SkillWorkspace
        {...opened}
        source={source}
        seen={skill}
        edits={edits}
        aside={
          !only && (
            <OnlyHere
              skills={skills}
              sharing={sharing}
              skill={skill}
              others={others}
              onChanged={onChanged}
            />
          )
        }
        problem={problem}
        notes={
          (only || note || skill.claudeHasOwn) && (
            <>
              {only && (
                <p className="skill-note">
                  This skill is in {AGENT_ENGINE_NAMES[only]}'s own folder. Your other computers
                  don't get it, and most other agents don't either.
                </p>
              )}
              {note && <p className="skill-note">{note}</p>}
              {skill.claudeHasOwn && (
                <p className="skill-note">
                  Claude reads its own skill of this name, in its own skills folder, not this one.
                </p>
              )}
            </>
          )
        }
        actions={
          <>
            {only && (
              <Button
                className="skill-use-with-all"
                size="sm"
                disabled={busy}
                title={busy ? "Finish your change first." : undefined}
                busy={working}
                onClick={() => giveToAll(only)}
              >
                {USE_WITH_ALL}
              </Button>
            )}
            {!compact && (
              <Button
                size="sm"
                variant="ghost"
                icon={<Icon name="agent" />}
                onClick={onAsk}
                aria-label="Change with an agent"
                title="Change with an agent"
              />
            )}
            <Button
              size="sm"
              variant="ghost"
              icon={<Icon name="more" />}
              title="More actions"
              aria-label={`Actions for ${title}`}
              busy={working}
              {...menu.button}
            />
            <ActionMenu menu={menu} label={title} groups={groups} />
          </>
        }
        onSaved={onChanged}
        onBusy={onBusy}
      />
      {renaming && (
        <SkillForm
          title="Rename skill"
          action="Rename"
          name={title}
          onClose={() => setRenaming(false)}
          onSubmit={async (to) => {
            await change({ kind: "rename", to, revision: skill.revision });
            if (here.current) onRenamed(to);
          }}
        />
      )}
      {creating && (
        <SkillForm
          title="New file"
          action="Create"
          ofFile
          onClose={() => setCreating(false)}
          onSubmit={async (typed) => {
            const to = withType(typed);
            await change({ kind: "file", path: to });
            if (here.current) onOpen(to);
          }}
        />
      )}
      {removing && (
        <ConfirmModal
          title={`Remove ${title}?`}
          destructive
          confirmLabel="Remove"
          onCancel={() => setRemoving(undefined)}
          onConfirm={() => {
            setRemoving(undefined);
            void run(() => skills.remove(source, removing.revision), onRemoved);
          }}
          body={
            <p className="confirm-rows-summary">
              {removing.linked
                ? `${losing}. Its folder is a link: the link goes, and what it leads to stays.`
                : note
                  ? "Matter deletes this local folder. A shared copy on another computer may come back."
                  : shared
                    ? "Matter deletes this folder here and removes the shared skill from your other computers when they connect."
                    : `${losing}, and its folder is deleted.`}
            </p>
          }
        />
      )}
    </>
  );
}
