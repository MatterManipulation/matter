import { GLUON_LIMITS } from "@matter/sdk";
import {
  type CardPropsOf,
  defineUi,
  type GluonProps,
  type PlaceProps,
  useCall,
  useLive,
  useNavigate,
  useWindowName,
} from "@matter/sdk/window";
import { Button, FieldRow, ListState, ProblemNotice, TextAreaField, TextField } from "@matter/ui";
import { useState } from "react";
import { matches } from "../src/notes.js";
import { type Note, notesService, TEXT_MAX } from "../src/service.js";
import "./styles.css";
import { views } from "./views.js";

function Notes() {
  const navigate = useNavigate<typeof views>();
  const live = useLive(notesService.state);
  const adding = useCall(notesService.add);
  const [title, setTitle] = useState("");
  const [query, setQuery] = useState("");
  const { notes } = live;
  const shown = notes.filter((note) => matches(note, query));
  return (
    <div className="notes">
      <form
        className="notes-add"
        onSubmit={(event) => {
          event.preventDefault();
          void adding.run({ title: title.trim() }).then((added) => {
            if (added.ok) navigate("note", { id: added.value.id });
          });
        }}
      >
        <TextField
          aria-label="New note"
          placeholder="A note's title"
          maxLength={GLUON_LIMITS.title}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
        <Button size="sm" type="submit" busy={adding.busy} disabled={!title.trim()}>
          Add
        </Button>
      </form>
      <ProblemNotice problem={adding.problem} />
      {notes.length === 0 ? (
        <ListState>No notes yet</ListState>
      ) : (
        <>
          <TextField
            type="search"
            aria-label="Find a note"
            placeholder="Find"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {shown.length === 0 ? (
            <ListState>No note's title has that</ListState>
          ) : (
            <ul className="notes-list">
              {shown.map((note) => (
                <li key={note.id}>
                  <Button
                    variant="ghost"
                    className="notes-title"
                    onClick={() => navigate("note", { id: note.id })}
                  >
                    {note.title}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function NotePage({ params }: PlaceProps<typeof views, "note">) {
  const navigate = useNavigate<typeof views>();
  const live = useLive(notesService.state);
  const note = live.notes.find((each) => each.id === params.id);
  // The page's, not the editor's: Matter sends the notes without this one
  // before the deletion's answer, and the editor goes with it, which would
  // end the call before its answer could take the window back to the list.
  const removing = useCall(notesService.remove);
  // The window's tab, its title bar and agents read it as the note it shows.
  useWindowName(note?.title);
  if (!note) return <ListState>This note was deleted.</ListState>;
  // A note edited elsewhere starts the draft again only when another note opens.
  return (
    <>
      <Editor
        key={note.id}
        note={note}
        deleting={removing.busy}
        onDelete={() =>
          void removing.run({ id: note.id }).then((removed) => {
            if (removed.ok) navigate("notes", {});
          })
        }
      />
      <ProblemNotice problem={removing.problem} />
    </>
  );
}

/** The note's draft, kept here until Save, safe from changes made elsewhere meanwhile. */
function Editor({ note, deleting, onDelete }: { note: Note; deleting: boolean; onDelete(): void }) {
  const saving = useCall(notesService.edit);
  const [title, setTitle] = useState(note.title);
  const [text, setText] = useState(note.text);
  const changed = title.trim() !== note.title || text !== note.text;
  const busy = saving.busy || deleting;
  return (
    <form
      className="notes-note"
      onSubmit={(event) => {
        event.preventDefault();
        void saving.run({ id: note.id, title: title.trim(), text });
      }}
    >
      <FieldRow label="Title">
        <TextField
          maxLength={GLUON_LIMITS.title}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
      </FieldRow>
      <FieldRow label="Text">
        <TextAreaField
          rows={10}
          maxLength={TEXT_MAX}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </FieldRow>
      <ProblemNotice problem={saving.problem} />
      <div className="notes-actions">
        <Button size="sm" type="submit" busy={busy} disabled={!changed || !title.trim()}>
          Save
        </Button>
        <Button size="sm" variant="ghost" busy={busy} onClick={onDelete}>
          Delete
        </Button>
      </div>
    </form>
  );
}

/** One note wherever it is held, drawn from the quark's live state as its window is. */
function PinnedNote({ id }: Pick<GluonProps<typeof views>, "id">) {
  const live = useLive(notesService.state);
  const note = live.notes.find((each) => each.id === id);
  if (!note) return <p className="notes-pinned">This note was deleted.</p>;
  return (
    <div className="notes-pinned">
      <strong>{note.title}</strong>
      {note.text && <p>{note.text}</p>}
    </div>
  );
}

function Added({ result }: CardPropsOf<typeof views, "added">) {
  return <PinnedNote id={result.id} />;
}

export default defineUi({
  views,
  components: { added: Added, notes: Notes, note: NotePage, "pinned-note": PinnedNote },
});
