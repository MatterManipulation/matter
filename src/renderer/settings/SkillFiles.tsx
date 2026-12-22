import {
  ActionMenu,
  Button,
  ConfirmModal,
  Icon,
  type MenuGroups,
  RenameField,
  useActionMenu,
} from "@matter/ui";
import {
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import type { SkillEntry } from "../../contract/skills.ts";
import {
  canMove,
  destinations,
  entriesIn,
  filesWithin,
  folderOf,
  foldersOver,
  isWithin,
  nameOf,
  pathIn,
  rebased,
  SKILL_FILE,
  withType,
} from "./skill-files.ts";

/** A file or folder about to be added to `folder`, its name being typed. */
interface Adding {
  readonly kind: SkillEntry["kind"];
  readonly folder: string;
}

/** What the person can do with the files of a skill of their own. Each act
 * answers whether it was done. */
export interface SkillFileEdits {
  /** One of these acts is under way: no other starts. */
  readonly working: boolean;
  /** The opened file holds what isn't saved yet: it stays where it is. */
  readonly unsaved: boolean;
  /** A removal here also removes from the person's other computers. */
  readonly shared: boolean;
  add(kind: SkillEntry["kind"], path: string): Promise<boolean>;
  move(entry: SkillEntry, to: string): Promise<boolean>;
  remove(entry: SkillEntry): Promise<boolean>;
}

/** What each row draws from. */
interface Listed {
  readonly entries: readonly SkillEntry[];
  readonly path: string;
  readonly folded: ReadonlySet<string>;
  /** The row being dragged, and the folder it is over ("" for the top). */
  readonly dragged: SkillEntry | undefined;
  readonly over: string | undefined;
  readonly edits: SkillFileEdits | undefined;
  readonly adding: Adding | undefined;
  /** The path whose name is a field now. */
  readonly renaming: string | undefined;
  onFold(folder: string, open: boolean): void;
  onOpen(path: string): void;
  onRename(path: string | undefined): void;
  onAdd(adding: Adding): void;
  onAdded(adding: Adding, name: string | null, byKey: boolean): void;
  onMove(entry: SkillEntry, to: string, byKey: boolean): void;
  onRemove(entry: SkillEntry): void;
  onDrag(entry: SkillEntry | undefined): void;
  onOver(folder: string | undefined): void;
  /** The keyboard goes to `path`'s row once it is drawn. */
  onFocus(path: string): void;
}

const ROW = "button.skill-file-name";

/**
 * A skill's files, as a tree: folders that fold, all open at first, and the
 * opened file marked. The arrow keys walk it, F2 renames and Delete removes,
 * as in a file manager, and a row dragged onto a folder moves there. `edits`,
 * on a skill of the person's own, gives each row its menu and the head its Add.
 */
export function SkillFiles({
  entries,
  path,
  edits,
  onOpen,
}: {
  entries: readonly SkillEntry[];
  path: string;
  edits?: SkillFileEdits | undefined;
  onOpen(path: string): void;
}) {
  const nav = useRef<HTMLElement>(null);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [dragged, setDragged] = useState<SkillEntry>();
  const [over, setOver] = useState<string>();
  const [renaming, setRenaming] = useState<string>();
  const [removing, setRemoving] = useState<SkillEntry>();
  const unfold = (...folders: string[]) =>
    setFolded((held) => new Set([...held].filter((each) => !folders.includes(each))));
  // A file opened from elsewhere (one just added or moved) shows in the list.
  const [shown, setShown] = useState(path);
  if (shown !== path) {
    setShown(path);
    unfold(...foldersOver(path));
  }
  // The folder something is being added to is open, for its field to show.
  const [adding, setAdding] = useState<Adding>();
  const addingTo = adding?.folder;
  const [addedTo, setAddedTo] = useState(addingTo);
  if (addedTo !== addingTo) {
    setAddedTo(addingTo);
    if (addingTo) unfold(...foldersOver(addingTo), addingTo);
  }

  /** The row to focus once it is drawn: a name typed or a removal takes the
   * row that had the keyboard away. */
  const wanted = useRef<string>(undefined);
  useEffect(() => {
    if (wanted.current === undefined) return;
    const focused = document.activeElement;
    // The person moved on: the keyboard stays where they are.
    if (focused && focused !== document.body && !nav.current?.contains(focused)) {
      wanted.current = undefined;
      return;
    }
    const row = [...(nav.current?.querySelectorAll<HTMLElement>(ROW) ?? [])].find(
      (each) => each.dataset.path === wanted.current,
    );
    if (!row) return;
    wanted.current = undefined;
    row.focus();
  });

  const listed: Listed = {
    entries,
    path,
    folded,
    dragged,
    over,
    edits,
    renaming,
    onFold: (folder, open) =>
      open ? unfold(folder) : setFolded((held) => new Set([...held, folder])),
    onOpen,
    onRename: setRenaming,
    adding,
    onAdd: setAdding,
    onAdded: (adding, typed, byKey) => {
      const name = typed && adding.kind === "file" ? withType(typed) : typed;
      setAdding(undefined);
      if (byKey) wanted.current = name ? pathIn(adding.folder, name) : adding.folder || path;
      if (name)
        void edits?.add(adding.kind, pathIn(adding.folder, name)).then((added) => {
          if (!added && byKey) wanted.current = adding.folder || path;
        });
    },
    onMove: (entry, to, byKey) => {
      if (byKey) wanted.current = to;
      void edits?.move(entry, to).then((moved) => {
        if (moved) {
          setFolded((held) => new Set([...held].map((each) => rebased(each, entry.path, to))));
          unfold(...foldersOver(to));
        } else if (byKey) wanted.current = entry.path;
      });
    },
    onRemove: setRemoving,
    onDrag: setDragged,
    onOver: setOver,
    onFocus: (row) => {
      wanted.current = row;
    },
  };

  const walk = (event: KeyboardEvent<HTMLElement>) => {
    if (!(event.target instanceof HTMLElement) || !event.target.matches(ROW)) return;
    const row = event.target;
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(ROW)];
    const at = rows.indexOf(row);
    const rowPath = row.dataset.path ?? "";
    const open = row.getAttribute("aria-expanded");
    const entry = entries.find((each) => each.path === rowPath);
    const changes =
      edits && !edits.working && entry && rowPath !== SKILL_FILE && !heldBack(edits, path, rowPath);
    const go = (next: HTMLElement | undefined) => next?.focus();
    if (event.key === "ArrowDown") go(rows[at + 1]);
    else if (event.key === "ArrowUp") go(rows[at - 1]);
    else if (event.key === "Home") go(rows[0]);
    else if (event.key === "End") go(rows.at(-1));
    else if (event.key === "ArrowRight" && open === "false") listed.onFold(rowPath, true);
    else if (event.key === "ArrowRight" && open === "true") go(rows[at + 1]);
    else if (event.key === "ArrowLeft" && open === "true") listed.onFold(rowPath, false);
    else if (event.key === "ArrowLeft")
      go(rows.find((each) => each.dataset.path === folderOf(rowPath)));
    else if (event.key === "F2" && changes) setRenaming(rowPath);
    else if (event.key === "Delete" && changes) setRemoving(entry);
    else return;
    event.preventDefault();
  };

  return (
    <nav
      ref={nav}
      className="skill-files"
      aria-label="Files in this skill"
      onKeyDown={walk}
      {...dropOn("", listed)}
    >
      <header className="skill-files-head">
        <h3 className="skill-files-title">Files</h3>
        {edits && (
          <>
            <Button
              size="sm"
              variant="ghost"
              icon={<Icon name="add" />}
              aria-label="New file"
              title="New file"
              disabled={edits.working}
              onClick={() => setAdding({ kind: "file", folder: "" })}
            />
            <Button
              size="sm"
              variant="ghost"
              icon={<Icon name="folderAdd" />}
              aria-label="New folder"
              title="New folder"
              disabled={edits.working}
              onClick={() => setAdding({ kind: "folder", folder: "" })}
            />
          </>
        )}
      </header>
      <Rows folder="" listed={listed} />
      {removing && edits && (
        <ConfirmModal
          title={`Remove ${nameOf(removing.path)}?`}
          destructive
          confirmLabel="Remove"
          onCancel={() => setRemoving(undefined)}
          onConfirm={() => {
            setRemoving(undefined);
            void edits.remove(removing).then((removed) => {
              if (removed) wanted.current = folderOf(removing.path) || SKILL_FILE;
            });
          }}
          body={
            <p className="confirm-rows-summary">
              {removalWords(entries, removing)}
              {edits.shared && " Your other computers remove it too."}
            </p>
          }
        />
      )}
    </nav>
  );
}

/** Whether an act on `at` waits for the opened file's change to be saved. */
const heldBack = (edits: SkillFileEdits, opened: string, at: string) =>
  edits.unsaved && isWithin(opened, at);

/** What lets `entry` be dragged to another folder. */
const dragOf = (entry: SkillEntry, listed: Listed) => {
  const { edits } = listed;
  if (!edits || edits.working || entry.path === SKILL_FILE) return {};
  if (listed.renaming === entry.path || heldBack(edits, listed.path, entry.path)) return {};
  return {
    draggable: true,
    "data-dragged": listed.dragged === entry || undefined,
    onDragStart: (event: DragEvent) => {
      // A row inside a folder is dragged without it.
      event.stopPropagation();
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", nameOf(entry.path));
      listed.onDrag(entry);
    },
    onDragEnd: () => {
      listed.onDrag(undefined);
      listed.onOver(undefined);
    },
  };
};

/** What takes a dragged row into `folder`: anywhere on it or in it. */
const dropOn = (folder: string, listed: Listed) => {
  const { dragged } = listed;
  if (!dragged) return {};
  // Let go over its own folder, it stays: the folder around doesn't get it.
  if (!canMove(dragged, folder)) {
    const stay = (event: DragEvent) => event.stopPropagation();
    return { onDragOver: stay, onDrop: stay };
  }
  return {
    "data-over": listed.over === folder || undefined,
    onDragOver: (event: DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      if (listed.over !== folder) listed.onOver(folder);
    },
    onDragLeave: () => listed.onOver(undefined),
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      listed.onDrag(undefined);
      listed.onOver(undefined);
      listed.onMove(dragged, pathIn(folder, nameOf(dragged.path)), false);
    },
  };
};

/** What removing `entry` takes with it. */
function removalWords(entries: readonly SkillEntry[], entry: SkillEntry) {
  if (entry.kind === "file") return "Agents no longer get this file.";
  const files = filesWithin(entries, entry.path);
  if (files === 0) return "The folder is empty.";
  return `The folder goes with the ${files === 1 ? "file" : `${files} files`} in it.`;
}

function Rows({ folder, listed }: { folder: string; listed: Listed }) {
  const { adding } = listed;
  return (
    <ul className="skill-files-rows">
      {adding?.folder === folder && (
        <li className="skill-file">
          <span className="skill-file-field">
            <span className="skill-file-turn" />
            <Icon name={adding.kind} />
            <RenameField
              name=""
              label={adding.kind === "file" ? "New file's name" : "New folder's name"}
              onDone={(name, byKey) => listed.onAdded(adding, name, byKey)}
            />
          </span>
        </li>
      )}
      {entriesIn(listed.entries, folder).map((entry) => (
        <li
          key={entry.path}
          {...dragOf(entry, listed)}
          {...(entry.kind === "folder" ? dropOn(entry.path, listed) : {})}
        >
          <Row entry={entry} listed={listed} />
          {entry.kind === "folder" && !listed.folded.has(entry.path) && (
            <Rows folder={entry.path} listed={listed} />
          )}
        </li>
      ))}
    </ul>
  );
}

function Row({ entry, listed }: { entry: SkillEntry; listed: Listed }) {
  const { path } = entry;
  const { edits } = listed;
  const name = nameOf(path);
  const isFolder = entry.kind === "folder";
  const open = isFolder && !listed.folded.has(path);
  const marks = (
    <>
      <span className="skill-file-turn">{isFolder && <Icon name="chevronRight" />}</span>
      <Icon name={entry.kind} />
    </>
  );
  if (edits && listed.renaming === path)
    return (
      <div className="skill-file">
        <span className="skill-file-field">
          {marks}
          <RenameField
            name={name}
            label={`${name}'s name`}
            onDone={(next, byKey) => {
              listed.onRename(undefined);
              if (next) listed.onMove(entry, pathIn(folderOf(path), next), byKey);
              else if (byKey) listed.onFocus(path);
            }}
          />
        </span>
      </div>
    );
  const button = (
    <button
      type="button"
      className="skill-file-name"
      data-path={path}
      title={name}
      {...(isFolder
        ? { "aria-expanded": open }
        : { "aria-current": listed.path === path ? ("page" as const) : undefined })}
      onClick={() => (isFolder ? listed.onFold(path, !open) : listed.onOpen(path))}
    >
      {marks}
      <span className="skill-file-label">{path === SKILL_FILE ? "Instructions" : name}</span>
    </button>
  );
  // The skill's own file is what makes it a skill: it stays where it is.
  if (!edits || path === SKILL_FILE) return <div className="skill-file">{button}</div>;
  return (
    <RowWithMenu entry={entry} listed={listed} edits={edits}>
      {button}
    </RowWithMenu>
  );
}

function RowWithMenu({
  entry,
  listed,
  edits,
  children,
}: {
  entry: SkillEntry;
  listed: Listed;
  edits: SkillFileEdits;
  children: ReactNode;
}) {
  const { path } = entry;
  const name = nameOf(path);
  const menu = useActionMenu({ disabled: edits.working });
  // What holds the opened file waits for its change to be saved.
  const held = heldBack(edits, listed.path, path) ? "Finish your change first." : false;
  const folders = destinations(listed.entries, entry);
  const groups: MenuGroups = [
    entry.kind === "folder"
      ? [
          { label: "New file…", onSelect: () => listed.onAdd({ kind: "file", folder: path }) },
          { label: "New folder…", onSelect: () => listed.onAdd({ kind: "folder", folder: path }) },
        ]
      : [],
    [
      { label: "Rename…", disabled: held, onSelect: () => listed.onRename(path) },
      ...(folders.length > 0
        ? [
            {
              kind: "submenu" as const,
              label: "Move to",
              disabled: held,
              groups: [
                folders.map((folder) => ({
                  id: folder,
                  label: folder || "Top of the skill",
                  onSelect: () => listed.onMove(entry, pathIn(folder, name), true),
                })),
              ],
            },
          ]
        : []),
    ],
    [
      {
        label: "Remove…",
        danger: true,
        disabled: held,
        onSelect: () => listed.onRemove(entry),
      },
    ],
  ];
  return (
    <div className="skill-file" data-menu-open={menu.open || undefined} {...menu.target}>
      {children}
      <Button
        size="xs"
        variant="ghost"
        className="skill-file-more"
        icon={<Icon name="more" />}
        aria-label={`Actions for ${name}`}
        disabled={edits.working}
        {...menu.button}
      />
      <ActionMenu menu={menu} label={name} groups={groups} />
    </div>
  );
}
