import type { CommandKeys } from "@matter/ui/host";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { ReactNode } from "react";
import { compareVersions } from "../sdk/date-version.ts";
import type { DesktopBridge } from "../sdk/desktop.ts";
import { isMatterWindow } from "../sdk/windows.ts";
import { BackgroundLayer } from "./backgrounds.tsx";
import { type Connections, isKept } from "./connections.ts";
import type { useQuarkRuntimes } from "./QuarkLoaders.tsx";
import { ShownWindow, type WindowActions, WindowContents } from "./ShownWindow.tsx";
import type { useShortcuts } from "./shortcuts/use-shortcuts.tsx";
import { spansLine, unreadOf } from "./spans-line.ts";
import type { stageWindows } from "./stage-windows.ts";
import { headerInsets } from "./title-row.ts";
import type { useBack } from "./use-back.ts";
import type { useComputerParts } from "./use-computer-parts.tsx";
import type { useLook } from "./use-look.ts";
import type { useTitleRow } from "./use-title-row.ts";
import { personOpenedAtom, type useWindowArea } from "./use-window-area.ts";
import type { placedStage, useWindowStage } from "./use-window-stage.ts";
import { WebPages } from "./WebPages.tsx";
import { TitleIcon, WindowDivider } from "./WindowFrame.tsx";
import { WindowMotion } from "./WindowMotion.tsx";
import type { webPages } from "./web-pages-engine.ts";
import { pageOf, type WindowId } from "./window-area.ts";

/** The first kit whose windows are pages in the hand: a sidebar made before it
 * may never say what the person picked. */
const HAND_KIT = "2026.12.29.21";
/** Matter's own windows run no quark's commands. */
const NO_KEYS: Readonly<Record<string, CommandKeys>> = {};

/**
 * The stage: the background, and over it the windows as this draw placed
 * them, each in its frame with its head (its title, its back arrow, the
 * computer it is away on, what it can't read everywhere), the web pages
 * agents show, the dividers between tiles and a swap's drag.
 */
export function WindowStage({
  placed: {
    active,
    zoomed,
    placement,
    tiled,
    zoomedId,
    frames,
    mini,
    swapping,
    swapTarget,
    updateRatio,
    stacked,
    stageCovered,
  },
  names: { title, titleParts, ownQuarkOf, conversationComputers },
  content,
  stage: {
    windowRecording,
    requests,
    windows: { area, layout, minimized, owner, flash },
  },
  parts: { awayComputerOf, reading, standing },
  quarkRuntimes: { saidQuarks, runtimes, keptQuarks },
  back: { backOf, mayGoBack },
  look: { background, theme, backgrounds },
  held,
  shortcuts,
  windowActions,
  pages,
  own,
  viewport,
  compact,
  hand,
  row,
  workspaceShows,
  buttonsFirst,
}: {
  placed: ReturnType<typeof placedStage>;
  names: ReturnType<typeof stageWindows>;
  /** What each window draws (`windowContents`). */
  content(id: WindowId): ReactNode;
  stage: ReturnType<typeof useWindowStage>;
  parts: ReturnType<typeof useComputerParts>;
  quarkRuntimes: ReturnType<typeof useQuarkRuntimes>;
  back: ReturnType<typeof useBack>;
  look: ReturnType<typeof useLook>;
  held: Connections;
  shortcuts: ReturnType<typeof useShortcuts>;
  windowActions: WindowActions;
  /** The web pages agents show, in the app's own window only. */
  pages: ReturnType<typeof webPages> | null;
  own: DesktopBridge | undefined;
  viewport: Parameters<typeof BackgroundLayer>[0]["viewport"];
  compact: boolean;
  /** The page is in the hand (`useFrame`). */
  hand: boolean;
  /** The title row as the windows' placing fits it. */
  row: ReturnType<ReturnType<typeof useTitleRow>["withFit"]>;
  /** Whether the first open is over and the windows show. */
  workspaceShows: boolean;
  /** Each window's own buttons lead its header, off a Mac (`WindowFrame`). */
  buttonsFirst: boolean;
}) {
  return (
    <main className="matter-stage">
      <BackgroundLayer
        background={background}
        palette={theme.palette}
        viewport={viewport}
        titleRow={row.room}
        compact={compact}
        covered={stageCovered}
        onError={backgrounds.report}
      />
      <div
        className="matter-workspace"
        data-arrangement={layout}
        data-zoomed={zoomed || undefined}
        // Home shows the background alone, no window through its glass (compact.css).
        data-home={(compact && area.home) || undefined}
        hidden={!workspaceShows}
      >
        <WindowMotion frames={frames} minimized={minimized} />
        <WindowContents.Provider value={content}>
          {stacked.map(({ id, tile, rect, onScreen, inSight, band }) => {
            const tabs = tile?.tabs ?? [id];
            const framed = isMatterWindow(id) ? undefined : owner(id);
            const awayComputer = awayComputerOf(id, framed);
            const windowSpans =
              framed && !isKept(framed) && reading.has(id)
                ? spansLine(
                    unreadOf(framed, saidQuarks, runtimes, held, {
                      ...standing,
                      kept: keptQuarks,
                    }),
                  )
                : null;
            const spansQuark = framed && !isKept(framed) ? framed.manifest.id : undefined;
            return (
              <ShownWindow
                key={id}
                id={id}
                title={title(id)}
                tabs={tabs}
                titles={Object.fromEntries(tabs.map((tab) => [tab, titleParts(tab)]))}
                active={active === id}
                // Home in the hand is over them all.
                inSight={inSight && !(hand && area.home)}
                band={band}
                // The small window floats in every layout: it moves as a floating one.
                tiled={tiled && id !== mini}
                mini={id === mini}
                compact={compact}
                hand={hand}
                page={pageOf(area, id)}
                buttonsFirst={buttonsFirst}
                zoomed={zoomedId === id}
                hidden={!onScreen}
                flashing={flash?.ids.includes(id) ?? false}
                recording={windowRecording.recorded === id ? windowRecording.stop : undefined}
                geometry={rect}
                header={headerInsets(rect, row.ends)}
                sidebarCollapsed={area.collapsed.includes(id)}
                sidebarWidth={area.sidebarWidths[id]}
                endPanelCollapsed={area.endPanelCollapsed.includes(id)}
                endPanelWidth={area.endPanelWidths[id]}
                back={backOf(id)}
                mayGoBack={mayGoBack(id)}
                quark={ownQuarkOf(id)}
                beforeHand={
                  framed !== undefined &&
                  !isKept(framed) &&
                  compareVersions(framed.manifest.kit, HAND_KIT) < 0
                }
                owner={area.computers[id]}
                computers={id === "conversation" ? conversationComputers() : undefined}
                awayComputer={awayComputer}
                spans={windowSpans}
                spansQuark={spansQuark}
                keys={isMatterWindow(id) ? NO_KEYS : shortcuts.keysOf(owner(id)?.manifest.id ?? "")}
                actions={windowActions}
              />
            );
          })}
        </WindowContents.Provider>
        {pages && own && (
          <WebPages
            pages={pages}
            web={own.web}
            windows={stacked.map(({ id, band }) => ({ id, band, title: title(id) }))}
            layout={frames}
            onFocusEnter={(id, fromGuest) => {
              // WebSurfaceRef.focus is already held by pageFocus. Content
              // over a page can focus on mount, so only guest entry ends restore.
              if (fromGuest) requests.used();
              windowActions.focusEntered(id);
            }}
            givingBack={requests.givingBack}
            shortcutKeys={shortcuts.pageKeys}
            onShortcut={shortcuts.fromPage}
          />
        )}
        {tiled &&
          placement.dividers.map((divider) => (
            <WindowDivider key={divider.split} divider={divider} onRatio={updateRatio} />
          ))}
        {swapping && (
          <>
            <div className="window-swap-shield" />
            {swapTarget && placement.tiles[swapTarget] && (
              <div
                className="window-swap-target"
                style={{
                  left: placement.tiles[swapTarget].rect.x,
                  top: placement.tiles[swapTarget].rect.y,
                  width: placement.tiles[swapTarget].rect.width,
                  height: placement.tiles[swapTarget].rect.height,
                }}
              />
            )}
            <div
              className="window-swap-label"
              role="status"
              style={{ left: swapping.x + 16, top: swapping.y + 16 }}
            >
              {swapTarget ? `Swap with ${title(swapTarget)}` : "Drop on another window"}
            </div>
          </>
        )}
      </div>
    </main>
  );
}

/** The tray of minimized windows, where the page has one (not compact). */
export function WindowTray({
  registry,
  windows: { minimized, raise: raiseWindow },
  names: { title, titleParts },
  compact,
  workspaceShows,
}: {
  registry: AtomRegistry.AtomRegistry;
  windows: ReturnType<typeof useWindowArea>;
  names: ReturnType<typeof stageWindows>;
  compact: boolean;
  /** Whether the first open is over and the windows show. */
  workspaceShows: boolean;
}) {
  return workspaceShows && !compact && minimized.length > 0 ? (
    <div className="status-bar matter-glass">
      <nav className="matter-window-tray" aria-label="Minimized windows">
        {minimized.map((id) => {
          const { icon } = titleParts(id);
          return (
            <button
              type="button"
              key={id}
              data-window-chip={id}
              onClick={() => {
                raiseWindow(id);
                registry.set(personOpenedAtom, id);
              }}
            >
              {icon && <TitleIcon icon={icon} />}
              <span>{title(id)}</span>
            </button>
          );
        })}
      </nav>
    </div>
  ) : null;
}
