import { Button, Icon, usePopover } from "@matter/ui";
import { useRef, useState } from "react";

export interface Format {
  label: string;
  sample: string;
  before: string;
  after?: string;
  shortcut?: string;
  line?: boolean;
  action?: "table" | "divider" | "destination" | "number" | "footnote";
  block?: boolean;
  hint?: string;
}

const groups: Record<string, Format[]> = {
  Essentials: [
    { label: "Heading", before: "## ", sample: "Heading", line: true, hint: "#   ##   ###" },
    { label: "Bold", before: "**", sample: "Bold", after: "**", shortcut: "b" },
    { label: "Italic", before: "*", sample: "Italic", after: "*", shortcut: "i" },
    {
      label: "Link",
      action: "destination",
      before: "[",
      sample: "Link",
      after: "](url)",
      shortcut: "k",
    },
    {
      label: "Table",
      action: "table",
      before: "| ",
      sample: "Column",
      block: true,
      hint: "| A   | B   |\n| --- | --- |\n| 1   | 2   |",
    },
    {
      label: "Image",
      action: "destination",
      before: "![",
      sample: "Description",
      after: "](image.png)",
    },
  ],
  Lists: [
    { label: "Bulleted list", before: "- ", sample: "Item", line: true },
    { label: "Numbered list", action: "number", before: "1. ", sample: "Step", line: true },
    { label: "Checklist", before: "- [ ] ", sample: "Task", line: true },
  ],
  Formatting: [
    { label: "Strikethrough", before: "~~", sample: "Text", after: "~~" },
    { label: "Quote", before: "> ", sample: "Quote", line: true },
    { label: "Note", before: "> [!NOTE]\n> ", sample: "Note", block: true },
    { label: "Divider", action: "divider", before: "", sample: "---", block: true },
    { label: "Footnote", action: "footnote", before: "[^1]\n\n[^1]: ", sample: "Note" },
  ],
  Technical: [
    { label: "Code", before: "`", sample: "Code", after: "`" },
    { label: "Code block", before: "```\n", sample: "Code", after: "\n```", block: true },
    { label: "Formula", before: "$", sample: "x^2", after: "$" },
    {
      label: "Diagram",
      before: "```mermaid\nflowchart LR\n  ",
      sample: "A --> B",
      after: "\n```",
      block: true,
    },
  ],
};

export const shortcutFormat = (key: string) =>
  groups.Essentials?.find((format) => format.shortcut === key.toLowerCase());

/** A rectangle pasted from a spreadsheet has tabs between cells. Never
 * discard a ragged row or silently pad a large selection into a matrix. */
function table(text: string) {
  const rows = text
    .replace(/\n$/, "")
    .split("\n")
    .map((row) =>
      row.split("\t").map((cell) => cell.trim().replaceAll("\\", "\\\\").replaceAll("|", "\\|")),
    );
  const first = rows[0] ?? [];
  if (first.length < 2 || !rows.every((row) => row.length === first.length)) {
    const heading = text ? rows.map((row) => row.join(" ")).join(" ") : "Column";
    return `| ${heading} | Value |\n| ------ | ----- |\n| Item   | 1     |`;
  }
  rows.splice(
    1,
    0,
    first.map(() => "---"),
  );
  return rows.map((row) => `| ${row.join(" | ")} |`).join("\n");
}

export function insertMarkdown(
  field: HTMLTextAreaElement,
  format: Format,
  change: (text: string) => void,
) {
  const { sample, after = "", line, block, action } = format;
  let { before } = format;
  const { selectionStart: start, selectionEnd: end, value: text } = field;
  const selected = text.slice(start, end);
  const value = selected || sample;
  const lead = text.slice(0, start);
  const tail = text.slice(end);
  if (action === "footnote") {
    const used = new Set(Array.from(text.matchAll(/\[\^(\d+)\]/g), (match) => match[1]));
    let id = 1;
    while (used.has(String(id))) id++;
    before = `[^${id}]\n\n[^${id}]: `;
  }
  const gap = block ? "\n\n" : line ? "\n" : "";
  const prefix = lead ? gap.slice(lead.endsWith("\n\n") ? 2 : lead.endsWith("\n") ? 1 : 0) : "";
  const suffix =
    (block || action === "footnote") && tail
      ? "\n\n".slice(tail.startsWith("\n\n") ? 2 : tail.startsWith("\n") ? 1 : 0)
      : "";
  let body = before + value + after;
  if (action === "table") body = table(selected);
  else if (action === "divider") body = selected ? `${selected}\n\n---` : "---";
  else if (line)
    body = value
      .split("\n")
      .map((row, i) => (action === "number" ? `${i + 1}. ` : before) + row)
      .join("\n");
  const replacement = prefix + body + suffix;
  field.focus();
  // Native insertion preserves the browser's undo stack.
  if (!document.execCommand?.("insertText", false, replacement)) {
    field.setRangeText(replacement);
    change(field.value);
  }
  const offset = start + prefix.length + before.length;
  const finish = start + replacement.length;
  if (action === "destination") field.setSelectionRange(offset + value.length + 2, finish - 1);
  else if (
    (action === "table" && selected) ||
    action === "divider" ||
    (line && selected.includes("\n"))
  )
    field.setSelectionRange(finish, finish);
  else field.setSelectionRange(offset, offset + value.length);
}

export function MarkdownHelp({ insert }: { insert(format: Format): void }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  usePopover(
    [anchor],
    open,
    () => setOpen(false),
    () => {
      setOpen(false);
      anchor.current?.querySelector("button")?.focus();
    },
  );
  return (
    <div className="skill-help" ref={anchor}>
      <Button
        size="sm"
        variant="ghost"
        icon={<Icon name="help" />}
        aria-label="Markdown"
        title="Markdown quick reference"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span>Markdown</span>
      </Button>
      {open && (
        <div className="skill-help-sheet">
          {Object.entries(groups).map(([group, formats]) => (
            <section key={group}>
              <h4>{group}</h4>
              {formats.map((format) => (
                <button
                  type="button"
                  key={format.label}
                  aria-label={`Insert ${format.label}`}
                  onClick={() => {
                    setOpen(false);
                    insert(format);
                  }}
                >
                  <span data-style={format.label}>
                    {format.label}
                    {format.action === "table" && <small>Or select pasted spreadsheet cells</small>}
                  </span>
                  <code>{format.hint ?? format.before + format.sample + (format.after ?? "")}</code>
                </button>
              ))}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
