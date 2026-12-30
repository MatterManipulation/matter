import { Button, ConfirmModal, TextField } from "@matter/ui";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { type Problem, problemOf } from "../sdk/errors.ts";
import type { FolderListing } from "../sdk/folders.ts";
import type { Connection } from "./connections.ts";

/** A name a file can be saved under in a folder: no separator, and not the
 * folder itself or its parent. */
const savable = (name: string) =>
  name !== "" && name !== "." && name !== ".." && !/[\\/]/.test(name);

/** Whether two names are one file on a computer of `machine`: Linux's names
 * tell case apart, and macOS's and Windows' don't by default, so there a
 * name that differs only in case asks too. */
const sameFile = (a: string, b: string, machine: NodeJS.Platform) =>
  machine === "darwin" || machine === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

/** `name` in `folder`, as that computer writes its paths. */
const inFolder = (folder: FolderListing, name: string) =>
  folder.path.endsWith(folder.separator)
    ? `${folder.path}${name}`
    : `${folder.path}${folder.separator}${name}`;

/**
 * Matter's chooser saving a file: its name, Cancel and Save (the hand's
 * sheet has no Cancel, and its Save says where, `saves`). Save answers the
 * name's path in the folder on screen once that computer says whether a file
 * of that name is there already; one that is asks once before it is replaced,
 * and a folder too large to read whole answers nothing, and says so.
 * `still` says whether the folder pressed on is still the one on screen, and
 * a check that comes back after the person moved on, or changed Name,
 * answers nothing.
 */
export function SaveAs({
  connection,
  folder,
  name,
  onName,
  still,
  onProblem,
  onCancel,
  onSave,
  saves = "Save",
}: {
  connection: Connection;
  /** The folder on screen, while it answers the last ask; none while one is read. */
  folder: FolderListing | undefined;
  name: string;
  onName(name: string): void;
  still(): () => boolean;
  onProblem(problem: Problem): void;
  onCancel?: (() => void) | undefined;
  onSave(path: string): void;
  saves?: ReactNode;
}) {
  const [checking, setChecking] = useState(false);
  /** The file already there, by the name asked about and its path, asked
   * about before it is replaced. */
  const [replacing, setReplacing] = useState<{ name: string; path: string }>();
  /** Counts Name's changes: a check made for an earlier name answers nothing. */
  const named = useRef(0);
  useEffect(() => {
    named.current += 1;
  }, [name]);
  const typed = name.trim();
  // A Windows computer's list of drives is no folder to save in.
  const path = folder && folder.path !== "" && savable(typed) ? inFolder(folder, typed) : undefined;
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!folder || !path || checking) return;
    const shown = still();
    const asked = named.current;
    setChecking(true);
    try {
      const there = await connection.matter.folders.list({
        path: folder.path,
        files: true,
        hidden: true,
        prefix: typed,
      });
      if (!shown() || asked !== named.current) return;
      const taken = there.entries.some(
        (entry) => entry.kind === "file" && sameFile(entry.name, typed, connection.matter.machine),
      );
      if (taken) setReplacing({ name: typed, path });
      else if (there.stopped)
        onProblem({
          message: `Matter couldn't check whether ${typed} is there already.`,
          guidance: "Save again, or under another name.",
        });
      else onSave(path);
    } catch (cause) {
      if (shown() && asked === named.current) onProblem(problemOf(cause));
    } finally {
      setChecking(false);
    }
  };
  return (
    <form className="chooser-save" onSubmit={(event) => void save(event)}>
      <TextField
        aria-label="Name"
        value={name}
        onChange={(event) => onName(event.target.value)}
        spellCheck={false}
        autoComplete="off"
      />
      <div className="pairing-sheet-actions">
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" variant="primary" disabled={!path} busy={checking}>
          {saves}
        </Button>
      </div>
      {replacing && (
        <ConfirmModal
          title={`Replace ${replacing.name}?`}
          body={null}
          destructive
          confirmLabel="Replace"
          onConfirm={() => onSave(replacing.path)}
          onCancel={() => setReplacing(undefined)}
        />
      )}
    </form>
  );
}
