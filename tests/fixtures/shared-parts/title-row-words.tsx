// The header and mark's real row layout, with controlled names and requests.
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { InstallCard } from "../../../src/renderer/InstallCard.tsx";
import {
  ShownWindow,
  type WindowActions,
  WindowContents,
} from "../../../src/renderer/ShownWindow.tsx";
import {
  fitTitleRow,
  HEADER_ROOM_MIN,
  headerInsets,
  ROW_CHIP_WORDS_MIN,
  TITLE_ROW_HEIGHT,
  WINDOW_HEADER_HEIGHT,
} from "../../../src/renderer/title-row.ts";
import { useTitleRow } from "../../../src/renderer/use-title-row.ts";
import { WaitingDialog } from "../../../src/renderer/WaitingDialog.tsx";
import { titleText, windowTitle } from "../../../src/renderer/window-places.ts";
import { MARK_SIZE } from "../../../src/sdk/appearance.ts";
import type { DesktopBridge } from "../../../src/sdk/desktop.ts";
import { surface } from "./drawn.ts";
import { Contents, clearRowWorkspace } from "./title-row-workspace.tsx";

export type WordsCase =
  | "title"
  | "chip"
  | "floor"
  | "narrow"
  | "card"
  | "none"
  | "install"
  | "long-who";
const long =
  "developer.mozilla.org · CSS container queries and containment for responsive layouts | MDN";
const noop = () => {};
const actions: WindowActions = {
  change: noop,
  raise: noop,
  focusEntered: noop,
  minimize: noop,
  toggleFocus: noop,
  close: noop,
  navigate: noop,
  about: noop,
  showOn: noop,
  swap: { start: noop, move: noop, finish: noop, cancel: noop, keyDown: noop },
  showAsks: () => noop,
};
const bridge: Pick<DesktopBridge, "platform" | "inApp" | "windowState" | "onWindowState"> = {
  platform: "darwin",
  inApp: true,
  windowState: { fullScreen: false },
  onWindowState: () => noop,
};
let root: Root | undefined, host: HTMLElement | undefined;
export function clearRowWords() {
  root?.unmount();
  host?.remove();
  root = undefined;
  host = undefined;
}
function Workspace({ mode }: { mode: WordsCase }) {
  const parts = windowTitle(
    "Atlas",
    mode === "title" || mode === "narrow" || mode === "install" ? long : "Riverside field guide",
  );

  const title = useTitleRow({
    width: innerWidth,
    bridge,
    inRow: true,
    size: MARK_SIZE.max,
    compact: false,
  });
  const width =
    mode === "floor"
      ? title.bare.start - 12 + HEADER_ROOM_MIN + ROW_CHIP_WORDS_MIN + 10
      : mode === "narrow"
        ? 350
        : innerWidth - 24;
  const hypothetical = { x: 12, y: 12, width, height: innerHeight - 24 };
  const fit = fitTitleRow(true, [hypothetical], title.bare),
    row = title.withFit(fit);
  const rect = { ...hypothetical, y: fit.topInset };
  return (
    <div
      className="app-root"
      style={{ "--window-header-height": `${WINDOW_HEADER_HEIGHT}px` } as React.CSSProperties}
    >
      <div className="app-title-row" style={{ height: TITLE_ROW_HEIGHT }} />
      <main className="matter-stage">
        <div className="matter-workspace">
          <WindowContents.Provider value={() => <Contents />}>
            <ShownWindow
              compact={false}
              keys={{}}
              id="quark:atlas"
              title={titleText(parts)}
              titles={{ "quark:atlas": parts }}
              tabs={["quark:atlas"]}
              active
              inSight
              band={250}
              tiled
              zoomed={false}
              hidden={false}
              flashing={false}
              geometry={rect}
              header={headerInsets(rect, row.ends)}
              sidebarCollapsed={false}
              sidebarWidth={undefined}
              endPanelCollapsed={false}
              endPanelWidth={undefined}
              back={{ label: "Back", view: "parent" }}
              quark="atlas"
              actions={actions}
            />
          </WindowContents.Provider>
        </div>
      </main>
      <div
        ref={row.beside.ref}
        className="title-row-beside"
        data-words={row.beside.words || undefined}
        style={row.beside.style}
      />
      {["chip", "floor", "card", "long-who"].includes(mode) && (
        <WaitingDialog
          beside={row.beside.element}
          items={[1, 2].map((n) => ({
            computer: "here",
            kind: "confirmation",
            id: `ask-${n}`,
            askedAt: n,
            request: {
              id: `ask-${n}`,
              askedAt: n,
              title:
                mode === "long-who"
                  ? "Review notes"
                  : "Review /tmp/riverside-field-guide before sharing it",
              rows: [],
              confirmLabel: "Continue",
              requester: { id: "atlas", installation: "atlas", title: "Atlas" },
              ...(mode === "long-who"
                ? {
                    caller: {
                      kind: "quark-agent" as const,
                      quark: "Atlas",
                      name: "Riverside field guide: the Meadow loop and the final review",
                      conversation: {
                        kind: "quark" as const,
                        installation: "atlas",
                        key: "review",
                        record: "atlas-record",
                      },
                    },
                  }
                : mode !== "card"
                  ? { caller: { kind: "matter-agent" as const } }
                  : {}),
            },
          }))}
          iconOf={() => undefined}
          answer={async () => ({ ok: true })}
          approve={async () => true}
          reply={async () => true}
          onLater={noop}
          go={noop}
          shows={() => false}
          top={row.mark.drop}
        />
      )}
      {mode === "install" && (
        <InstallCard
          installs={{
            pass: false,
            tools: false,
            waiting: 0,
            failed: [],
            updatable: [],
            building: [
              {
                id: "build",
                quark: "a",
                title: "A",
                kind: "install",
                by: "agent",
                step: "building",
              },
            ],
          }}
          drop={row.mark.drop}
          beside={row.beside.element}
          onCancel={noop}
          onAskToFix={noop}
          onUpdate={noop}
          onDismiss={noop}
        />
      )}
    </div>
  );
}
export async function drawRowWords(mode: WordsCase) {
  clearRowWorkspace();
  if (!root) {
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  }
  flushSync(() => root?.render(<Workspace mode={mode} />));
  await surface(() => host?.querySelector('button[aria-label="Action three"]') ?? null);
  if (mode === "chip" || mode === "floor" || mode === "long-who")
    await surface(() => host?.querySelector(".waiting-line") ?? null);
  if (mode === "install") await surface(() => host?.querySelector(".install-notice-line") ?? null);
  if (mode === "card")
    await surface(() => document.querySelector(".waiting-card:not(.waiting-line)"));
  const beside = host?.querySelector(".title-row-beside");
  if (!beside) throw Error("No row chip host");
  // The row's earlier ResizeObserver reserves this host's width. A queued
  // compositor frame can precede that layout delivery after a scene change.
  await new Promise<void>((done) => {
    const observer = new ResizeObserver(() => {
      observer.disconnect();
      done();
    });
    observer.observe(beside);
  });
}
const box = (e: Element | Range) => {
  const r = e.getBoundingClientRect();
  return { left: r.left, right: r.right, width: r.width };
};
const words = (e: Element) => ({
  text: e.textContent,
  scroll: e.scrollWidth,
  client: e.clientWidth,
  overflow: getComputedStyle(e).overflowX,
  ellipsis: getComputedStyle(e).textOverflow,
  ...box(e),
});
/** Glyph positions include spacing across inline boundaries, even past the cut. */
function separatorGaps(title: Element) {
  const walker = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
  const glyphs: { text: string; left: number; right: number }[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (let at = 0; at < (node.textContent?.length ?? 0); at++) {
      const text = node.textContent?.[at] ?? "";
      if (!text.trim()) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      glyphs.push({ text, ...box(range) });
    }
  }
  return glyphs.flatMap((glyph, at) => {
    const before = glyphs[at - 1],
      after = glyphs[at + 1];
    return glyph.text === "·" && before && after
      ? [{ before: glyph.left - before.right, after: after.left - glyph.right }]
      : [];
  });
}
export function readRowWords() {
  if (!host) throw Error("No row words drawn");
  const header = host.querySelector("header"),
    title = host.querySelector(".floating-window-title"),
    beside = host.querySelector(".title-row-beside");
  if (!header || !title || !beside) throw Error("No row header drawn");
  const chip = host.querySelector(".waiting-line, .install-notice-line"),
    text = chip?.querySelector(".waiting-line-text, :scope > span:last-child");
  return {
    title: words(title),
    separators: separatorGaps(title),
    parts: [...title.querySelectorAll("span")].map(words),
    headerStart: box(header.querySelector("button") as Element).left,
    rowStart:
      box(header).left +
      parseFloat(getComputedStyle(header).paddingInlineStart) -
      parseFloat(getComputedStyle(header.parentElement as Element).borderLeftWidth),
    beside: box(beside),
    chip:
      chip && text
        ? {
            ...box(chip),
            text: words(text),
            parts: [...text.querySelectorAll("span")].map(words),
            buttons: [...chip.querySelectorAll("button")].map(box),
          }
        : null,
    card: !!document.querySelector(".waiting-card:not(.waiting-line)"),
  };
}
Object.assign(window, { drawRowWords, readRowWords, clearRowWords });
