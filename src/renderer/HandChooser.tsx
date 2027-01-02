import { useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import {
  ActionMenu,
  Button,
  Icon,
  ModalBackdrop,
  ModalPanel,
  ProblemNotice,
  SearchField,
  useActionMenu,
} from "@matter/ui";
import { useEscapeLayer } from "@matter/ui/host";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { FolderEntry, FolderListing } from "../sdk/folders.ts";
import { copyText } from "../ui/copy.ts";
import { useShownWait } from "../ui/shown-wait.ts";
import { WaitingWords } from "../ui/waiting.tsx";
import { SaveAs } from "./SaveAs.tsx";
import type { Choosing } from "./shell/chooser.ts";
import { nameOf, showFile } from "./shell/file-sheet.ts";
import { listsFiles, titleOf, useFolderReading } from "./use-folder-reading.ts";
import { isElsewhereAtom } from "./use-window-area.ts";

/** What is typed is a place, not how a name starts: from the root, from the
 * home there, from a drive, or on another machine. */
const isPath = (typed: string) => /^(~$|~?[\\/]|[a-z]:[\\/])/i.test(typed.trim());

/** A folder by name; a Windows computer's list of drives has no path. */
const folderName = (path: string) => (path === "" ? "Drives" : nameOf(path));

/** What a folder read has to say, in one line where its first row would be. */
function saidOf(listing: FolderListing, files: boolean, narrowed: boolean): string | null {
  if (listing.stopped === "many") return "These are the first names only. Type how one starts.";
  if (listing.stopped === "slow") return "Slow to read: some names may be missing.";
  if (listing.entries.length > 0) return null;
  if (narrowed) return "Nothing starts so here.";
  return files ? "No files here." : "No folders here.";
}

/**
 * Matter's chooser in the hand (`FolderChooser` is the desk's): one sheet at
 * its full height, headed by the folder it is in, with the way up before its
 * name and its path under it. A tap goes into a folder, or chooses a file; the
 * one answer at the foot takes the folder shown. The search narrows the names,
 * and a whole path typed or pasted there goes to it. The system's Back goes up
 * a folder, and from the one it opened at cancels, as a drag down and a tap
 * beside it do from anywhere.
 */
export function HandChooser({ choosing }: { choosing: Choosing }) {
  const { connection, ask, answer } = choosing;
  const registry = useContext(RegistryContext);
  const elsewhere = useAtomValue(isElsewhereAtom)(connection.computer.id);
  const [query, setQuery] = useState("");
  /** Where it opened. */
  const [first, setFirst] = useState<string>();
  const folder = useFolderReading(
    choosing,
    (listed, asked) => {
      setFirst((path) => path ?? listed.path);
      // A path that led nowhere stays, to be put right.
      setQuery((typed) => (typed.trim() === asked ? "" : typed));
    },
    { follows: true },
  );
  const { listing, shown, current, latest, problem, picked } = folder;
  const [name, setName] = useState(ask.kind === "save" ? (ask.suggestedName ?? "") : "");
  const [copied, setCopied] = useState<string>();
  const menu = useActionMenu();

  const reading = !current && !problem;
  const slow = useShownWait(reading ? true : null) !== null && reading;
  /** Why the folder asked for couldn't be read; a save's failure leaves it as it is. */
  const unread = current ? undefined : problem;
  /** The folder asked for has its place on screen, though nothing of it came. */
  const asking = slow || unread !== undefined;
  const path = asking ? latest.path : listing?.path;
  const above = asking ? listing?.path : (listing?.parent ?? undefined);

  const search = (typed: string) => {
    setQuery(typed);
    folder.setFilter(isPath(typed) ? "" : typed);
  };
  const enter = (to: string | undefined) => {
    setQuery("");
    folder.go(to);
  };
  const close = () => answer(null);
  useEscapeLayer(
    () => (query ? search("") : enter(above)),
    query !== "" || (above !== undefined && (asking || path !== first)),
  );

  const rows = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const sheet = rows.current?.parentElement;
    if (!shown || !sheet) return;
    // On a phone's side the rows scroll with their sheet: what is listed anew starts at its top.
    sheet.scrollTop = 0;
    sheet.querySelector('[aria-pressed="true"], [aria-current="true"]')?.scrollIntoView();
  }, [shown]);

  const tapped = (entry: FolderEntry) => {
    if (entry.kind !== "file") return enter(entry.path);
    if (ask.kind === "choose") return answer(entry.path);
    folder.setPicked(entry);
    if (ask.kind === "save") setName(entry.name);
    else showFile(registry, connection, entry.path);
  };
  const copy = (what: string) =>
    void copyText(what).then(
      () => setCopied(what),
      () => toast.error("Matter couldn't copy the path."),
    );

  const title = titleOf(choosing);
  const called = path === undefined ? (asking ? "Home" : "") : folderName(path);
  const chosen = current ? picked?.path || listing?.path : undefined;
  const said = unread ? (
    unread.message
  ) : slow ? (
    <WaitingWords>Reading this folder…</WaitingWords>
  ) : (
    listing && saidOf(listing, listsFiles(choosing), folder.filter !== "")
  );
  const says = (act: string) => <span className="hand-chooser-says">{`${act} ${called}`}</span>;
  return (
    <ModalBackdrop onClose={close} label={`Close ${title}`}>
      <ModalPanel width="narrow" className="hand-chooser" aria-label={title}>
        <div className="matter-sheet-head">
          <Button
            variant="ghost"
            aria-label="Up a folder"
            icon={<Icon name="chevronLeft" />}
            disabled={above === undefined}
            onClick={() => enter(above)}
          />
          <h2 className="matter-sheet-name">{called}</h2>
          <Button {...menu.button} variant="ghost" aria-label="More" icon={<Icon name="more" />} />
          <p className="matter-sheet-detail">
            {elsewhere && <span>{connection.computer.name}</span>}
            <span className="hand-chooser-path">
              <bdi dir="ltr">{path}</bdi>
            </span>
          </p>
        </div>
        <SearchField
          label="Search or path"
          placeholder="Name starts with, or a path"
          value={query}
          onValue={search}
          autoCapitalize="none"
          autoComplete="off"
          enterKeyHint={isPath(query) ? "go" : "search"}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData("text").trim();
            const { selectionStart, selectionEnd, value } = event.currentTarget;
            const whole = selectionStart === 0 && selectionEnd === value.length;
            if (!whole || !isPath(pasted)) return;
            event.preventDefault();
            setQuery(pasted);
            folder.go(pasted);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.currentTarget.blur();
            if (isPath(query)) folder.go(query.trim());
          }}
        />
        <ul key={path} ref={rows} className="hand-chooser-rows" aria-label={called}>
          {said && (
            <li className="hand-chooser-said">
              <span role="status">{said}</span>
            </li>
          )}
          {!asking &&
            listing?.entries.map((entry) => (
              <li key={entry.path}>
                <button
                  type="button"
                  className="hand-chooser-row"
                  aria-pressed={entry.kind === "file" ? entry === picked : undefined}
                  aria-current={entry.kind !== "file" && entry === picked ? "true" : undefined}
                  onClick={() => tapped(entry)}
                >
                  <Icon
                    name={
                      entry.kind === "file" ? "file" : entry.kind === "link" ? "link" : "folder"
                    }
                  />
                  <span>{entry.name}</span>
                </button>
              </li>
            ))}
        </ul>
        {/* Its folder stands: what failed is the save. */}
        {current && problem && <ProblemNotice problem={problem} />}
        {ask.kind === "save" ? (
          <SaveAs
            connection={connection}
            folder={current ? (listing ?? undefined) : undefined}
            name={name}
            onName={setName}
            still={folder.still}
            onProblem={folder.setProblem}
            onSave={answer}
            saves={says("Save in")}
          />
        ) : ask.kind === "show" ? (
          <div className="hand-chooser-foot">
            <Button variant="primary" disabled={!chosen} onClick={() => chosen && copy(chosen)}>
              {chosen !== undefined && copied === chosen ? "Copied" : "Copy path"}
            </Button>
          </div>
        ) : (
          !ask.files && (
            <div className="hand-chooser-foot">
              <Button variant="primary" disabled={!chosen} onClick={() => chosen && answer(chosen)}>
                {says("Choose")}
              </Button>
            </div>
          )
        )}
        <ActionMenu
          menu={menu}
          label="More"
          groups={[
            [
              { label: "Home", onSelect: () => enter(listing?.home) },
              {
                label: "Show hidden files",
                pressed: folder.hidden,
                onSelect: () => folder.setHidden(!folder.hidden),
              },
            ],
          ]}
        />
      </ModalPanel>
    </ModalBackdrop>
  );
}
