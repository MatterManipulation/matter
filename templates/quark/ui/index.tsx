import { defineUi, useCall, useLive } from "@matter/sdk/window";
import {
  Button,
  Icon,
  ListState,
  ProblemNotice,
  TextField,
  Tooltip,
  WindowActions,
} from "@matter/ui";
import { useState } from "react";
import { type Item, List } from "../src/service.js";
import "./styles.css";
import { views } from "./views.js";

/** One item: its own component, so its toggle runs on its own. Its removal
 * is the list's: Matter sends the list without the item before the call's
 * answer, and a call ends with the component holding it, so a row that held
 * its own removal would be gone before it could hear how it went. */
function Row({
  item,
  removing,
  onRemove,
}: {
  item: Item;
  removing: boolean;
  onRemove: () => void;
}) {
  const toggling = useCall(List.toggle);
  return (
    <li data-done={item.done || undefined}>
      <label>
        <input
          type="checkbox"
          aria-busy={toggling.busy}
          checked={item.done}
          onChange={() => void toggling.run({ id: item.id })}
        />
        {item.title}
      </label>
      <Tooltip label={`Remove ${item.title}`}>
        <Button
          size="xs"
          variant="ghost"
          busy={removing}
          aria-label={`Remove ${item.title}`}
          icon={<Icon name="delete" />}
          onClick={onRemove}
        />
      </Tooltip>
      <ProblemNotice problem={toggling.problem} />
    </li>
  );
}

export function View() {
  const items = useLive(List.state, (list) => list.items);
  const adding = useCall(List.add);
  const removing = useCall(List.remove);
  const checking = useCall(List.toggle);
  const [title, setTitle] = useState("");
  const done = items.filter((item) => item.done);
  const left = items.filter((item) => !item.done);
  /** One after another, as a call's handle runs one at a time, to the first that fails. */
  const each = async (some: typeof items, run: typeof removing.run) => {
    for (const { id } of some) if (!(await run({ id })).ok) return;
  };
  return (
    <div className="starter">
      <WindowActions
        lead={{
          label: "Check all",
          disabled: left.length === 0 && "Nothing is left to check",
          busy: checking.busy,
          onSelect: () => void each(left, checking.run),
        }}
        actions={[
          {
            label: "Remove done",
            icon: "delete",
            danger: true,
            disabled: done.length === 0 && "Nothing is done yet",
            busy: removing.busy,
            onSelect: () => void each(done, removing.run),
          },
        ]}
      />
      <form
        className="starter-add"
        onSubmit={(event) => {
          event.preventDefault();
          void adding.run({ title }).then((added) => {
            if (added.ok) setTitle("");
          });
        }}
      >
        <TextField
          aria-label="New item"
          placeholder="Add an item"
          maxLength={200}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
        <Button size="sm" type="submit" busy={adding.busy} disabled={!title.trim()}>
          Add
        </Button>
      </form>
      <ProblemNotice problem={adding.problem ?? removing.problem ?? checking.problem} />
      {items.length === 0 ? (
        <ListState>Nothing here yet</ListState>
      ) : (
        <ul className="starter-items">
          {items.map((item) => (
            <Row
              key={item.id}
              item={item}
              removing={removing.busy}
              onRemove={() => void removing.run({ id: item.id })}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

export default defineUi({ views, components: { list: View } });
