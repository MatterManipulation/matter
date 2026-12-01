import { editPreview } from "./diff-lines.ts";
import { type editPatches, patchPreview } from "./edit-patches.ts";
import type { ConversationTool as ToolEntry } from "./types.ts";

/** Keys for items the engine sends without ids: what each is, and which
 * occurrence of it, so two alike stay apart and an item keeps its key while
 * others change. */
export function keyed<Item>(items: readonly Item[], what: (item: Item) => string) {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const base = what(item);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { key: `${base}#${count}`, item };
  });
}

/** An edit's changed lines: every change, then the context around it, with
 * what is left out shown where it was. Diffed once per edit (`editPreview`),
 * not on each render of what shows it. */
export function Diff(
  props:
    | { diff: NonNullable<ToolEntry["diffs"]>[number] }
    | {
        patch: ReturnType<typeof editPatches>[number];
      },
) {
  const path = "diff" in props ? props.diff.path : props.patch.path;
  const rows = "diff" in props ? editPreview(props.diff) : patchPreview(props.patch);
  return (
    <figure className="matter-conversation conversation-diff">
      <figcaption className="conversation-diff-path">{path}</figcaption>
      {rows.map((row) =>
        row.sign === "…" ? (
          <div key={row.at} className="conversation-diff-gap">
            {row.omitted === 1 ? "1 line" : `${row.omitted} lines`}
          </div>
        ) : (
          <div key={row.at} className="conversation-diff-line" data-sign={row.sign}>
            <span aria-hidden="true">{row.sign}</span>
            {row.text}
          </div>
        ),
      )}
    </figure>
  );
}
