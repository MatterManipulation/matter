import { defineUi, useLive } from "@matter/sdk/window";
import { ListState } from "@matter/ui";
import { notesService } from "../src/service.js";
import { views } from "./views.js";

function List() {
  const notes = useLive(notesService.state, (state) => state.notes);
  return <ListState>{notes.length ? notes.join(", ") : "No notes"}</ListState>;
}

export default defineUi({ views, components: { list: List } });
