import { useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import {
  Button,
  Icon,
  ModalBackdrop,
  ModalPanel,
  ProblemNotice,
  Switch,
  TextField,
} from "@matter/ui";
import { useSheets } from "@matter/ui/host";
import { type FormEvent, useContext, useId, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { FolderEntry } from "../sdk/folders.ts";
import { copyText } from "../ui/copy.ts";
import { useShownWait } from "../ui/shown-wait.ts";
import { WorkingDots } from "../ui/waiting.tsx";
import { HandChooser } from "./HandChooser.tsx";
import { SaveAs } from "./SaveAs.tsx";
import { type Choosing, choosingAtom } from "./shell/chooser.ts";
import { showFile } from "./shell/file-sheet.ts";
import { listsFiles, titleOf, useFolderReading } from "./use-folder-reading.ts";

/** Matter's own chooser while a quark asks it: one at a time (`choosingAtom`),
 * in the hand's own form there. */
export function FolderChooserSheet() {
  const choosing = useAtomValue(choosingAtom);
  const sheets = useSheets();
  if (!choosing) return null;
  const Chooser = sheets ? HandChooser : FolderChooser;
  return <Chooser key={choosing.id} choosing={choosing} />;
}

/**
 * A folder or a file of one computer, chosen where the person isn't at it:
 * titled with its computer's name, the path as a field they can type or
 * paste into, the folder's entries as rows (its folders, its files too when
 * a file is asked), Up, home to start, hidden names behind a switch, and
 * Choose. Each folder is asked of that computer's server, which gives every
 * path whole; a list that stopped short says so, and the filter narrows it.
 * Showing a file in its folder, it opens at that folder with the file
 * marked, and offers Copy path and Close in place of Cancel and Choose.
 * Saving one, it lists the folder's files too, and a name field filled with
 * the name suggested, which a file's row pressed fills (`SaveAs`).
 * The sheet keeps one size while it is open, its rows scrolling inside, so
 * nothing moves under the pointer as a folder turns out empty.
 */
function FolderChooser({ choosing }: { choosing: Choosing }) {
  const { connection, ask, answer } = choosing;
  const registry = useContext(RegistryContext);
  const files = listsFiles(choosing);
  const heading = useId();
  const [typed, setTyped] = useState("");
  const folder = useFolderReading(choosing, (listed) => setTyped(listed.path));
  const { listing, shown, current, latest, problem, picked, setPicked, filter, list } = folder;
  /** The name a file is saved under. */
  const [name, setName] = useState(ask.kind === "save" ? (ask.suggestedName ?? "") : "");
  /** The path Copy path last copied. */
  const [copied, setCopied] = useState<string>();
  /** The folder whose row the person pressed, by the ask that reads it. */
  const [opening, setOpening] = useState<{ ask: number; path: string } | null>(null);
  const at = listing?.path;
  // A long path shows its end: the folder the person is in.
  const pathField = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const field = pathField.current;
    if (at !== undefined && field) field.scrollLeft = field.scrollWidth;
  }, [at]);
  // The entry marked as its folder opens may be far down the list.
  const rows = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    if (shown)
      rows.current
        ?.querySelector('[aria-pressed="true"], [aria-current]')
        ?.scrollIntoView({ block: "nearest" });
  }, [shown]);
  const go = (event: FormEvent) => {
    event.preventDefault();
    folder.go(typed);
  };
  const close = () => answer(null);
  const what = files ? "file" : "folder";
  const title = titleOf(choosing);
  // A folder asked, or a file shown: the one pressed, else the folder on
  // screen; a file asked: the one pressed.
  const chosen = current
    ? (picked?.path ?? (ask.kind === "choose" && ask.files ? undefined : listing?.path))
    : undefined;
  const copy = (path: string) =>
    void copyText(path).then(
      () => setCopied(path),
      () => toast.error("Matter couldn't copy the path."),
    );
  return (
    <ModalBackdrop onClose={close} label={`Close ${title}`}>
      <ModalPanel width="narrow" className="chooser-sheet" aria-labelledby={heading}>
        <h2 id={heading} className="pairing-sheet-title">
          {title}
        </h2>
        <form className="chooser-path" onSubmit={go}>
          <TextField
            ref={pathField}
            aria-label="Path"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
          <Button type="submit" size="sm">
            Go
          </Button>
        </form>
        <div className="chooser-tools">
          <Button
            size="sm"
            variant="ghost"
            icon={<Icon name="arrowUp" />}
            disabled={listing === null || listing.parent === null}
            onClick={() => listing?.parent !== null && void list(listing?.parent)}
          >
            Up
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void list(listing?.home)}>
            Home
          </Button>
          <TextField
            aria-label="Filter"
            placeholder="Starts with"
            value={filter}
            onChange={(event) => folder.setFilter(event.target.value)}
          />
          <label className="chooser-hidden">
            Show hidden
            <Switch label="Show hidden" checked={folder.hidden} onChange={folder.setHidden} />
          </label>
        </div>
        {problem && <ProblemNotice problem={problem} />}
        <ul ref={rows} className="chooser-rows" aria-label={listing?.path ?? "Folder"}>
          {listing?.entries.map((entry) => (
            <li key={entry.path}>
              <ChooserRow
                entry={entry}
                picked={entry === picked}
                opening={
                  opening?.path === entry.path &&
                  opening.ask === latest.ask &&
                  !current &&
                  problem === undefined
                }
                {...(ask.kind === "show" && entry.kind === "file"
                  ? { onOpen: () => showFile(registry, connection, entry.path) }
                  : {})}
                onPress={() => {
                  if (ask.kind === "save" && entry.kind === "file") setName(entry.name);
                  if (entry.kind !== "folder") return setPicked(entry);
                  setOpening({ ask: folder.nextAsk(), path: entry.path });
                  void list(entry.path);
                }}
              />
            </li>
          ))}
          {listing && listing.entries.length === 0 && (
            <li className="chooser-empty">
              {filter ? "Nothing starts so here." : `No ${what}s here.`}
            </li>
          )}
        </ul>
        {listing?.stopped && (
          <p className="matter-field-hint">
            {listing.stopped === "many"
              ? "This shows the first names only. Type how a name starts."
              : "Slow to read: some names may be missing. Type how one starts."}
          </p>
        )}
        {ask.kind === "save" ? (
          <SaveAs
            connection={connection}
            folder={current ? (listing ?? undefined) : undefined}
            name={name}
            onName={setName}
            still={folder.still}
            onProblem={folder.setProblem}
            onCancel={close}
            onSave={answer}
          />
        ) : (
          <div className="pairing-sheet-actions">
            <Button variant="ghost" onClick={close}>
              {ask.kind === "show" ? "Close" : "Cancel"}
            </Button>
            {ask.kind === "show" && (
              <Button
                disabled={!current || picked?.kind !== "file"}
                onClick={() => picked && showFile(registry, connection, picked.path)}
              >
                Open
              </Button>
            )}
            {ask.kind === "show" ? (
              <Button disabled={!chosen} onClick={() => chosen && copy(chosen)}>
                {chosen !== undefined && copied === chosen ? "Copied" : "Copy path"}
              </Button>
            ) : (
              <Button variant="primary" disabled={!chosen} onClick={() => chosen && answer(chosen)}>
                Choose
              </Button>
            )}
          </div>
        )}
      </ModalPanel>
    </ModalBackdrop>
  );
}

/** One entry of the folder shown: a folder opens on a press, a file or a
 * link is picked; a file shown in its folder opens in Matter's sheet by
 * Enter or a double press (`onOpen`). A folder pressed that is slow to read says so on its own
 * row, by the timing rule (`useShownWait`): Matter's dots after its name
 * until its listing comes, the listing it came from staying under it. */
function ChooserRow({
  entry,
  picked,
  opening,
  onPress,
  onOpen,
}: {
  entry: FolderEntry;
  picked: boolean;
  opening: boolean;
  onPress: () => void;
  onOpen?: () => void;
}) {
  const said = useShownWait(opening ? true : null) !== null;
  return (
    <button
      type="button"
      className="chooser-row"
      aria-pressed={entry.kind === "folder" ? undefined : picked}
      // A folder shown in its parent is marked, and still opens on a press.
      aria-current={entry.kind === "folder" && picked ? "true" : undefined}
      aria-busy={said || undefined}
      onClick={onPress}
      onDoubleClick={onOpen}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !onOpen) return;
        event.preventDefault();
        onPress();
        onOpen();
      }}
    >
      <Icon name={entry.kind === "file" ? "file" : entry.kind === "link" ? "link" : "folder"} />
      <span>{entry.name}</span>
      {said && <WorkingDots />}
    </button>
  );
}
