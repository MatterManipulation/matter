import { Button, Icon, TextAreaField } from "@matter/ui";
import { ConversationMarkdown } from "@matter/ui/host";
import { useDeferredValue, useLayoutEffect, useRef, useState } from "react";
import { type Format, insertMarkdown, MarkdownHelp, shortcutFormat } from "./SkillMarkdown.tsx";
import { SKILL_FILE } from "./skill-files.ts";

function Divider({ width, resize }: { width: number; resize(percent: number): void }) {
  return (
    <input
      type="range"
      min="25"
      max="75"
      value={width}
      aria-label="Writing space"
      aria-valuetext={`${width}%`}
      className="skill-divider"
      onChange={(event) => resize(event.currentTarget.valueAsNumber)}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const input = event.currentTarget;
        const bounds = input.parentElement?.getBoundingClientRect();
        if (!input.hasPointerCapture(event.pointerId) || !bounds) return;
        resize(
          Math.max(
            25,
            Math.min(75, Math.round(((event.clientX - bounds.left) / bounds.width) * 100)),
          ),
        );
      }}
      onDoubleClick={() => resize(50)}
    />
  );
}

/** Follow the reading position in either pane without bouncing rounded
 * scroll offsets back into the pane the person is using. */
function usePairedScroll(
  view: string,
  input: React.RefObject<HTMLTextAreaElement | null>,
  output: React.RefObject<HTMLDivElement | null>,
) {
  const position = useRef(0);
  // A phone shows one side at a time. Take the reading position along when
  // switching sides, just as when both are visible.
  useLayoutEffect(() => {
    if (view === "write" && !output.current) return;
    for (const pane of [input.current, output.current]) {
      if (pane?.clientHeight)
        pane.scrollTop = position.current * (pane.scrollHeight - pane.clientHeight);
    }
  }, [input, output, view]);
  const moved = useRef<{ pane: HTMLElement; top: number } | null>(null);
  return (from: HTMLElement, to: HTMLElement | null) => {
    if (moved.current?.pane === from && moved.current.top === from.scrollTop) return;
    const distance = from.scrollHeight - from.clientHeight;
    if (distance <= 0 || !from.clientHeight) return;
    position.current = from.scrollTop / distance;
    if (!to?.clientHeight) return;
    to.scrollTop = position.current * (to.scrollHeight - to.clientHeight);
    moved.current = { pane: to, top: to.scrollTop };
  };
}

export function SkillEditor({
  text,
  path,
  description,
  changeDescription,
  save,
  markdown,
  change,
  openExternal,
}: {
  text: string;
  path: string;
  description: string | undefined;
  changeDescription(value: string): void;
  save(): void;
  markdown: boolean;
  change(text: string): void;
  openExternal(url: string): void;
}) {
  const described = markdown && path === SKILL_FILE;
  const [preferred, setView] = useState<"write" | "both" | "preview">(markdown ? "both" : "write");
  const [narrow, setNarrow] = useState(false);
  const view = narrow && preferred === "both" ? "write" : preferred;
  const [width, resize] = useState(50);
  const input = useRef<HTMLTextAreaElement>(null);
  const output = useRef<HTMLDivElement>(null);
  const preview = useDeferredValue(text);
  const scroll = usePairedScroll(view, input, output);
  // Create opens straight into typing. Focus and fit the panes before the first paint.
  useLayoutEffect(() => {
    const field = input.current;
    field?.focus({ preventScroll: true });
    const pane = field?.parentElement;
    if (!pane || typeof ResizeObserver === "undefined") return;
    const fitPanes = (width: number) => setNarrow(width < 620);
    fitPanes(pane.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) fitPanes(entry.contentRect.width);
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);
  const saveKey = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      save();
    }
  };
  const insert = (format: Format) => {
    if (input.current) insertMarkdown(input.current, format, change);
  };
  return (
    <div className="skill-editor" data-view={view}>
      <div className="skill-editor-bar">
        {described && (
          <label className="skill-description">
            When to use <Icon name="pencil" />
            <TextAreaField
              rows={1}
              noResize
              placeholder="Describe when agents should use this skill…"
              value={description ?? ""}
              onKeyDown={saveKey}
              onChange={(event) => changeDescription(event.target.value)}
            />
          </label>
        )}
        {markdown && (
          <>
            <fieldset className="skill-modes" aria-label="Editor layout">
              {(["write", "both", "preview"] as const)
                .filter((mode) => mode !== "both" || !narrow)
                .map((mode) => (
                  <Button
                    key={mode}
                    size="sm"
                    variant="ghost"
                    aria-pressed={view === mode}
                    onClick={() => setView(mode)}
                  >
                    {{ write: "Write", both: "Split", preview: "Preview" }[mode]}
                  </Button>
                ))}
            </fieldset>
            {view !== "preview" && <MarkdownHelp insert={insert} />}
          </>
        )}
      </div>
      <div
        className="skill-panes"
        style={{
          gridTemplateColumns: view === "both" ? `${width}% 0 minmax(0,1fr)` : "minmax(0,1fr)",
        }}
      >
        <textarea
          className="skill-draft"
          ref={input}
          aria-label={markdown ? "Markdown" : "File text"}
          onScroll={(event) => scroll(event.currentTarget, output.current)}
          placeholder={
            !markdown
              ? "Start writing…"
              : path === SKILL_FILE
                ? "Write the steps your agent should follow…"
                : "Write your instructions here…"
          }
          value={text}
          onChange={(event) => change(event.currentTarget.value)}
          onKeyDown={(event) => {
            saveKey(event);
            if (!(event.metaKey || event.ctrlKey) || !markdown || event.altKey || event.shiftKey)
              return;
            const format = shortcutFormat(event.key);
            if (format) {
              event.preventDefault();
              insert(format);
            }
          }}
        />
        {view === "both" && <Divider width={width} resize={resize} />}
        {markdown && (
          <div
            ref={output}
            className="skill-body skill-output"
            onScroll={(event) => scroll(event.currentTarget, input.current)}
          >
            {/* Hidden in Write, so not drawn: a phone types there. */}
            {view === "write" ? null : preview ? (
              <ConversationMarkdown text={preview} onOpenLink={openExternal} />
            ) : (
              <p className="skill-quiet">Your preview will appear here.</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
