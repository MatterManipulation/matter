import type { GluonProps, PlaceProps } from "@matter/sdk/window";
import { defineUi } from "@matter/sdk/window";
import { views } from "./views.js";

function Note({ params }: PlaceProps<typeof views, "note">) {
  return <p>Note {params.id}</p>;
}
function PinnedNote({ id }: GluonProps) {
  return <p>Pinned {id}</p>;
}

export default defineUi({
  views,
  components: { list: () => <p>Notes</p>, note: Note, "pinned-note": PinnedNote },
});
