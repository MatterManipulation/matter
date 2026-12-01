// Matter's web pages as its shell draws them, for the fixtures' own pages:
// the real engine and `WebPages`, with the windows a fixture says it has.
import { WebPagesContext } from "@matter/ui/host";
import { type ReactNode, useState } from "react";
import { WebPages } from "../../../src/renderer/WebPages.tsx";
import { type ShownWindow, webPages } from "../../../src/renderer/web-pages-engine.ts";
import type { WindowId } from "../../../src/renderer/window-area.ts";
import { WINDOW_BAND } from "../../../src/renderer/window-bands.ts";
import type { DesktopBridge } from "../../../src/sdk/desktop.ts";

/** What the fixture's main gave the page for a bridge (`main.ts`). */
const web = (window as unknown as { matter: { web: DesktopBridge["web"] } }).matter.web;
export const HANDLE = (window as unknown as { HANDLE: string }).HANDLE;
/** What the engine asked of the shell, for a scenario to read. */
export const heard: { entered: string[]; shortcuts: unknown[] } = { entered: [], shortcuts: [] };

export function Pages({
  windows,
  layout,
  children,
}: {
  windows: readonly ShownWindow[];
  /** Where the windows are: a change places the pages again. */
  layout?: unknown;
  children: ReactNode;
}) {
  const [pages] = useState(() => webPages(web));
  return (
    <WebPagesContext value={pages.host}>
      {children}
      <WebPages
        pages={pages}
        web={web}
        windows={windows}
        layout={layout}
        onFocusEnter={(id) => heard.entered.push(id)}
        givingBack={(focus) => focus()}
        shortcutKeys={[]}
        onShortcut={(press) => heard.shortcuts.push(press)}
      />
    </WebPagesContext>
  );
}

/** A window as `WindowFrame` draws it: its glass, its title, and the layer over its pages. */
export function FixtureWindow({
  id,
  title,
  band,
  box,
  children,
}: {
  id: WindowId;
  title: string;
  band: number;
  box: { left: number; top: number; width: number; height: number };
  children: ReactNode;
}) {
  return (
    <div className="floating-window-place" data-window-id={id}>
      <div
        id={id}
        className="floating-window"
        role="dialog"
        aria-label={title}
        style={{ ...box, zIndex: band }}
      >
        {/* Its title, which takes the focus for the window as a whole. */}
        <button
          type="button"
          className="floating-window-drag"
          tabIndex={-1}
          style={{ position: "absolute", right: 4, top: 4 }}
        >
          {title}
        </button>
        {children}
      </div>
      <div className="floating-window-over" style={{ ...box, zIndex: band + WINDOW_BAND.over }}>
        <div className="floating-window-sheets" />
      </div>
    </div>
  );
}
