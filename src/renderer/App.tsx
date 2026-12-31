import { useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { Button, ListState, ProblemNotice } from "@matter/ui";
import { HandContext, LoopbackContext, QuarkRunsContext, WebPagesContext } from "@matter/ui/host";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { CSSProperties, ReactNode } from "react";
import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
} from "react";
import { Toaster } from "sonner";
import type { AgentBridge } from "../agent/bridge.ts";
import { saveArea, savedArea } from "../home/window-area.ts";
import type { DesktopBridge } from "../sdk/desktop.ts";
import { type Problem, problemOf } from "../sdk/errors.ts";
import { WITHOUT_QUARK_WINDOWS } from "../sdk/windows.ts";
import { Icon } from "../ui/icons.tsx";
import { WaitingLine } from "../ui/waiting.tsx";
import type { Device } from "./bridges.ts";
import { paletteActs, useCommands } from "./Commands.tsx";
import { type Connection, type Connections, NO_PLACED_STATE } from "./connections.ts";
import { DictationLayer, useRecording } from "./dictation/DictationLayer.tsx";
import { FileSheet } from "./FileSheet.tsx";
import { FolderChooserSheet } from "./FolderChooser.tsx";
import { MarkCards, useMarkCards } from "./MarkCards.tsx";
import { handCardTop } from "./mark-place.ts";
import { WEB_PAGES_NOWHERE } from "./on-the-computer.tsx";
import { useFirstOpen } from "./onboarding/use-first-open.ts";

const LazyFirstOpen = lazy(() =>
  import("./onboarding/FirstOpen.tsx").then((m) => ({ default: m.FirstOpen })),
);

import { Pour } from "./Pour.tsx";
import { QuarkLoaders, useQuarkRuntimes } from "./QuarkLoaders.tsx";
import { defaultLoadQuark, type LoadQuark, QuarkLogContext } from "./quark-runtime.tsx";
import { NOWHERE } from "./shell/connection.tsx";
import { dictationAtom } from "./shell/facts.ts";
import { refusal } from "./shell/main.ts";
import { matterStateAtom, startAgainAtom } from "./shell/matter-state.ts";
import { workingAtom } from "./shell/notices.ts";
import { connectionsAtom, pageStart, ShellAtoms } from "./shell/registry.tsx";
import { type OpensOn, SHOWN_NOW } from "./shell/settings.ts";
import { useRequest } from "./shell/use-request.ts";
import { CommandRegisterContext, ShortcutsContext } from "./shortcuts/use-shortcuts.tsx";
import { stageWindows } from "./stage-windows.ts";
import { COMPACT_CARD_TOP, cardTop, TITLE_ROW_HEIGHT, WINDOW_HEADER_HEIGHT } from "./title-row.ts";
import { UpdateAllWhenAsked, useUpdates } from "./Updates.tsx";
import { useBack } from "./use-back.ts";
import { useComputerParts } from "./use-computer-parts.tsx";
import { useDesktopHosts } from "./use-desktop-hosts.ts";
import { useDesktopSignals } from "./use-desktop-signals.ts";
import { useFrame } from "./use-frame.ts";
import { useLook } from "./use-look.ts";
import { useAskMatter, useConversationOpens } from "./use-matter-conversation.ts";
import { usePageLife } from "./use-page-life.ts";
import { useFocusPersonOpened, usePersonOpens } from "./use-person-opens.ts";
import { isElsewhereAtom, knownAtom, windowAreaAtom } from "./use-window-area.ts";
import { placedStage, useWindowActions, useWindowStage } from "./use-window-stage.ts";
import { useWaitingAsks, WaitingCard } from "./WaitingCard.tsx";
import { WindowStage, WindowTray } from "./WindowStage.tsx";
import { WorkspaceMark } from "./WorkspaceMark.tsx";
import { answeredIn, cardItems, isPersons } from "./waiting.ts";
import type { WindowArea } from "./window-area.ts";
import { EMPTY_AREA, opened, withoutQuarkWindows } from "./window-area.ts";
import { windowContents } from "./window-contents.tsx";
import { withoutFailing } from "./window-failures.ts";
import { WINDOW_STATUS_HEIGHT } from "./window-layout.ts";

/** Where small notices show: in the small bar's place, under a card there (`--notice-top`, waiting.css). */
const NOTICE_TOP = { top: "var(--notice-top)" };
/** On a narrow page too, in its middle: the toast library insets one from the left alone. */
const NOTICE_TOP_NARROW = { ...NOTICE_TOP, left: 0, right: 0 };
/** How a small notice says it went. */
const NOTICE_ICONS = { success: <Icon name="check" />, error: <Icon name="warning" /> };
/** Dictation's card as a page on another device takes it: no take of the computer's to record. */
const NO_TAKE = { kind: "none" } as const;

/** What Matter's page draws for: a computer's own page, its bridges given
 * (`bridge`, and its agents' `agentBridge`, absent in tests of something
 * else), with the other computers it reaches; or a device with no computer
 * of its own (`device`), with the connections it holds. */
type MatterAppProps = (
  | {
      bridge: DesktopBridge;
      agentBridge?: AgentBridge | undefined;
      elsewhere?: readonly Connection[];
    }
  | { device: Device; held?: Connections }
) & { loadQuark?: LoadQuark };

/** What a page on another device opens with before it has saved anything,
 * its first start after pairing: Matter's conversation, not an empty screen. */
const DEVICE_FIRST_AREA = opened(EMPTY_AREA, "conversation");

/** The page's device and the connections it starts with. */
const startOf = (props: MatterAppProps) =>
  pageStart(
    "device" in props
      ? { device: props.device, ...(props.held ? { held: props.held } : {}) }
      : {
          bridge: props.bridge,
          agent: props.agentBridge,
          ...(props.elsewhere ? { elsewhere: props.elsewhere } : {}),
        },
  );

export function MatterApp(props: MatterAppProps) {
  // A page's device and its first connections never change.
  const [{ device, held }] = useState(() => startOf(props));
  const [loaded, setLoaded] = useState(() => {
    try {
      // A kept window that failed as the page started twice in a row starts closed.
      const { area: saved, closed } = withoutFailing(
        savedArea(localStorage, device.inApp ? EMPTY_AREA : DEVICE_FIRST_AREA),
      );
      if (location.hash !== WITHOUT_QUARK_WINDOWS)
        return { ok: true as const, area: saved, closed };
      // Once: a reload after this one opens what is open by then.
      history.replaceState(null, "", location.pathname);
      return { ok: true as const, area: withoutQuarkWindows(saved), closed };
    } catch (error) {
      return { ok: false as const, problem: problemOf(error) };
    }
  });
  return loaded.ok ? (
    <ShellAtoms device={device} held={held} starting={[[windowAreaAtom, loaded.area]]}>
      <MatterWorkspace
        device={device}
        closedAsFailing={loaded.closed}
        {...(props.loadQuark ? { loadQuark: props.loadQuark } : {})}
      />
    </ShellAtoms>
  ) : (
    <AreaProblem
      problem={loaded.problem}
      onFresh={(area) => setLoaded({ ok: true, area, closed: [] })}
    />
  );
}

function AreaProblem({ problem, onFresh }: { problem: Problem; onFresh(area: WindowArea): void }) {
  const [writeProblem, setWriteProblem] = useState<Problem>();
  const shown = writeProblem ?? problem;
  const startFresh = () => {
    try {
      saveArea(EMPTY_AREA);
    } catch (error) {
      setWriteProblem(problemOf(error));
      return;
    }
    onFresh(EMPTY_AREA);
  };
  return (
    <ListState>
      <ProblemNotice problem={shown} />
      <Button onClick={startFresh}>Start with no windows open</Button>
    </ListState>
  );
}

/** The page while its own computer's state is a moment away: the startup
 * line goes on, or why main refused the read. */
function StartingPage({ said }: { said: Parameters<typeof refusal>[0] }) {
  // Main refused the read: said until a push brings Matter's state.
  const unread = refusal(said);
  return (
    <div className="app-root">
      <div className="app-title-row" style={{ height: TITLE_ROW_HEIGHT }} />
      {unread ? (
        <ListState>
          <ProblemNotice problem={unread} />
        </ListState>
      ) : (
        // The startup line goes on, in its place (`index.html`): under the
        // head's room, where a window's first line is.
        <WaitingLine atOnce style={{ marginTop: `calc(${TITLE_ROW_HEIGHT}px + var(--safe-top))` }}>
          Starting Matter…
        </WaitingLine>
      )}
    </div>
  );
}

/** What every part of the page reads from its context: the quark runs, a
 * quark's log, the shortcuts, web pages, the loopback host and the hand. */
function PageContexts({
  quarkRuntimes,
  shortcuts,
  pages,
  loopback,
  hand,
  children,
}: {
  quarkRuntimes: ReturnType<typeof useQuarkRuntimes>;
  shortcuts: ReturnType<typeof useCommands>["shortcuts"];
  pages: ReturnType<typeof useDesktopHosts>["pages"];
  loopback: ReturnType<typeof useDesktopHosts>["loopback"];
  hand: ReturnType<typeof useFrame>["hand"];
  children: ReactNode;
}) {
  return (
    <QuarkRunsContext value={quarkRuntimes.runsByOn.runs}>
      <QuarkLogContext.Provider value={quarkRuntimes.writeQuarkLog}>
        <ShortcutsContext.Provider value={shortcuts}>
          <CommandRegisterContext.Provider value={shortcuts.register}>
            <WebPagesContext value={pages ? pages.host : WEB_PAGES_NOWHERE}>
              <LoopbackContext value={loopback}>
                <HandContext value={hand}>{children}</HandContext>
              </LoopbackContext>
            </WebPagesContext>
          </CommandRegisterContext.Provider>
        </ShortcutsContext.Provider>
      </QuarkLogContext.Provider>
    </QuarkRunsContext>
  );
}

/** No kept window closed as the page started. */
const NONE_CLOSED: readonly string[] = [];

/** Matter's page under a registry of its own (`ShellAtoms`): `MatterApp`
 * draws it once it has read the saved area; a test draws it under a registry
 * it holds, to change what the page holds as a reach would. */
export function MatterWorkspace({
  device,
  closedAsFailing = NONE_CLOSED,
  loadQuark = defaultLoadQuark,
}: {
  device: Device;
  /** The kept windows the page started with closed, as they failed twice in a row. */
  closedAsFailing?: readonly string[];
  loadQuark?: LoadQuark;
}) {
  const registry = useContext(RegistryContext);
  // Every computer's quarks the page reaches, its own first: each loads, and
  // each is bound, through its own computer's connection.
  const held = useAtomValue(connectionsAtom);
  // The computers a window may be of, once known: what Matter's conversation
  // keeps of one ends once it is removed.
  const known = useAtomValue(knownAtom);
  const isElsewhere = useAtomValue(isElsewhereAtom);
  const knownComputers = useMemo(
    () => (known === null ? null : new Set<string>(JSON.parse(known))),
    [known],
  );
  /** The page's own computer's connection (`Connections.here`): Matter's own
   * windows, cards, notices and status are its in this slice, and what only
   * it does (a Controller, an update, dictation, web pages). A page with no
   * computer of its own has none, and draws its frame bare. */
  const here = held.here;
  const own = here?.matter;
  const ownId = here?.computer.id ?? NOWHERE;
  /** Where what is this computer's opens: on it; on a page with none, on the one shown now. */
  const atHere = useMemo<OpensOn>(
    () => (ownId === NOWHERE ? SHOWN_NOW : { computer: ownId }),
    [ownId],
  );
  // Whether any computer's agent works now, Matter's own or a quark's.
  const agentsWork = useAtomValue(workingAtom);
  const waitingAsks = useWaitingAsks(registry, held);
  const said = useAtomValue(matterStateAtom);
  const state = AsyncResult.getOrElse(said, () => null);
  const startAgain = useRequest(startAgainAtom(ownId));
  const quarkRuntimes = useQuarkRuntimes({ registry, held, state });
  const { runtimes, everyQuark } = quarkRuntimes;
  const { pages, loopback } = useDesktopHosts(device, own);
  const look = useLook(registry, runtimes);
  const { appearance, theme } = look;
  usePageLife({ registry, held, device, closedAsFailing });

  // The windows, what the person opens in them, and the computers they are of.
  const stage = useWindowStage(device);
  const windows = stage.windows;
  const opens = usePersonOpens({ registry, windows, atHere });
  const parts = useComputerParts({ registry, device, held, quarkRuntimes, opens, windows });
  const backNav = useBack({ registry, device, held, windows });
  const windowActions = useWindowActions({ stage, opens, asks: waitingAsks.asks });
  const dictation = useAtomValue(dictationAtom);
  // Dictation is the app's own computer's: a page on another device records nothing for its takes.
  const recording = useRecording(own?.dictation, device.inApp ? dictation.card : NO_TAKE);
  const voice = useCallback(() => recording.current.current?.level() ?? 0, [recording.current]);
  /** Opens a link in the person's browser: the same function for the page's life. */
  const openExternal = useCallback((url: string) => void device.openExternal(url), [device]);

  // Matter's conversation, the first open, the frame, and what the page tells the person.
  const conversation = useConversationOpens({
    registry,
    device,
    own,
    ownId,
    everyQuark,
    windows,
    opens,
  });
  const first = useFirstOpen({ ownId, conversation, windows });
  const { workspaceShows, toastsMounted } = first;
  const { viewport, coarse, hand, compact, inHand, titleRow, pours, pour, pourHome, poured } =
    useFrame({
      device,
      workspaceShows,
      markSize: appearance.mark.size,
    });
  const closeHome = () => backNav.nucleusControl.current?.close();
  const atHome = inHand && windows.area.home;
  // One the person picked, by its notice, is answered on its card: home gives way.
  const { picked } = waitingAsks.dialog;
  const givesWay = useEffectEvent(() => atHome && closeHome());
  useEffect(() => {
    if (picked) givesWay();
  }, [picked]);
  const cards = useMarkCards({
    registry,
    held,
    workspaceShows,
    inHand,
    // Read as a turn ends, from the draw that placed the windows (below).
    computerOfWindow: (id) => computerOfWindow(id),
    conversation,
    windows,
    opens,
    closeHome,
  });
  useDesktopSignals({ registry, own, workspaceShows, windows, opens, atHere });
  const updates = useUpdates({ device, own, ownId });
  const matterAsks = useAskMatter({ registry, conversation, workspaceShows, windows });
  useFocusPersonOpened(registry);
  const commands = useCommands({
    registry,
    device,
    own,
    held,
    ownId,
    quarks: state?.quarks ?? [],
    windows,
    workspaceShows,
    compact,
    opens,
    onBar: () => {
      const mark = backNav.nucleusControl.current;
      if (mark?.shown()) mark.close();
      else mark?.show();
    },
    closeBar: () => {
      const mark = backNav.nucleusControl.current;
      if (mark?.shown()) mark.close();
    },
    // What a palette row does is made as the page draws (below).
    perform: (target, title) => perform(target, title),
  });
  // The app's own computer's state is a moment away: its frame waits for it.
  // A page with no computer of its own draws its frame at once, bare.
  if (!state && here) return <StartingPage said={said} />;
  /** Matter's state as the frame draws it: none on a page with no computer of its own. */
  const frameState = state ?? NO_PLACED_STATE;
  const { perform, searchBox, runFound } = paletteActs({
    commands,
    registry,
    frameState,
    everyQuark,
    compact,
    look,
    windows,
    opens,
    conversation,
  });
  const names = stageWindows({
    registry,
    held,
    windows,
    runtimes,
    everyQuark,
    isElsewhere,
    matterShown: parts.matterShown,
  });
  const { computerOfWindow } = names;
  // Off a Mac each window's own buttons lead its header, by the viewer's system.
  const buttonsFirst = device.platform !== "darwin";
  const placed = placedStage({
    stage,
    registry,
    viewport,
    compact,
    row: titleRow.bare,
    workspaceShows,
    buttonsFirst,
    appearance,
    names,
    drawsIn: conversation.conversations.drawsIn,
    pour,
    pourHome,
  });
  const { frames, drawnFront } = placed;
  const content = windowContents({
    held,
    knownComputers,
    atHere,
    frames,
    replayOnboarding: first.replayOnboarding,
    startAgain,
    openExternal,
    windows,
    parts,
    quarkRuntimes,
    look,
    updates,
    asking: matterAsks,
    opens,
    conversation,
  });
  const dialogItems = cardItems(waitingAsks.waiting, waitingAsks.drawn, (id) =>
    frames.some((frame) => frame.id === id && frame.inSight) ? computerOfWindow(id) : undefined,
  );
  // Home in the hand lists what conversations ask: no card says it there too. Over a
  // page that asks something itself, one at a time: only the person's own request
  // shows, or the one they picked.
  const { putAway, called } = waitingAsks.dialog;
  const asksInPlace = inHand && dialogItems.length < waitingAsks.waiting.length;
  // What they put away there waits on Home alone.
  const kept = inHand ? dialogItems.filter(({ id }) => !putAway?.has(id)) : dialogItems;
  const cardAsks = atHome
    ? kept.filter((item) => answeredIn(item) === undefined)
    : asksInPlace
      ? kept.filter((item) => isPersons(item) || item.id === called)
      : kept;
  const card = cards.cardFor({
    waiting: cardAsks.length > 0 && (inHand || putAway === null),
    asksInPlace,
    installsStepAside: matterAsks.askedMatter && matterAsks.conversationInFront,
  });
  const row = titleRow.withFit(placed.rowFit);
  backNav.drewFront(drawnFront);
  // The small bar's place, by the windows it would lie over.
  const cardsTop = inHand
    ? handCardTop(atHome)
    : compact
      ? COMPACT_CARD_TOP
      : cardTop(
          frames.flatMap((frame) => (frame.onScreen ? [frame.rect] : [])),
          row.ends,
          viewport.width,
        );
  const shell = (
    <div
      className="app-root"
      data-intro={first.markHidden || undefined}
      data-compact={compact || undefined}
      data-hand={inHand || undefined}
      style={
        {
          "--app-status-height": `${WINDOW_STATUS_HEIGHT}px`,
          "--window-header-height": `${WINDOW_HEADER_HEIGHT}px`,
        } as CSSProperties
      }
    >
      {/* Keep this first and below the stage. Chromium collects app-region rectangles in
          layout-tree order (parent before children); Electron applies them in order, last
          wins: strip drag, headers drag, their controls no-drag, then the mark and overlays
          no-drag. A later strip would fill the holes again, even with pointer-events: none. */}
      <div className="app-title-row" style={{ height: TITLE_ROW_HEIGHT }} />
      <QuarkLoaders
        runtimes={quarkRuntimes}
        held={held}
        loadQuark={loadQuark}
        isHere={parts.isHere}
      />
      <WindowStage
        placed={placed}
        names={names}
        content={content}
        stage={stage}
        parts={parts}
        quarkRuntimes={quarkRuntimes}
        back={backNav}
        look={look}
        held={held}
        shortcuts={commands.shortcuts}
        windowActions={windowActions}
        pages={pages}
        own={own}
        viewport={viewport}
        compact={compact}
        hand={inHand}
        row={row}
        workspaceShows={workspaceShows}
        buttonsFirst={buttonsFirst}
      />
      <WindowTray
        registry={registry}
        windows={windows}
        names={names}
        compact={compact}
        workspaceShows={workspaceShows}
      />
      {(first.firstOpen.introPlaying || first.onboarding.step !== "done") && (
        <Suspense fallback={null}>
          <LazyFirstOpen
            first={first}
            inks={look.nightInks}
            palette={theme.palette}
            home={titleRow.middle}
            top={row.mark.drop}
            openExternal={openExternal}
          />
        </Suspense>
      )}
      {pours.length > 0 && <Pour pours={pours} inks={look.inks} onDone={poured} />}
      {/* Ahead of the mark, which reads where its card is once the card has moved. */}
      <MarkCards
        card={card}
        top={cardsTop}
        waiting={() => (
          <WaitingCard
            asks={waitingAsks}
            items={cardAsks}
            held={held}
            scopeOf={parts.scopeOf}
            showConversation={conversation.showConversation}
            shows={placed.showsConversation}
            placed={conversation.isPlaced}
            showBar={() => backNav.nucleusControl.current?.show()}
            closeHome={closeHome}
          />
        )}
        cards={cards}
        held={held}
        registry={registry}
        askToFix={matterAsks.askToFix}
        reviewUpdates={updates.reviewUpdates}
        opens={opens}
        showConversation={conversation.showConversation}
        closeHome={closeHome}
      />
      <WorkspaceMark
        palette={theme.palette}
        first={first}
        agentsWork={agentsWork}
        waitingAsks={waitingAsks}
        dialogItems={dialogItems}
        onCard={card.kind === "waiting" ? cardAsks : []}
        card={card}
        visible={placed.visible}
        drawnFront={drawnFront}
        frameState={frameState}
        quarkRuntimes={quarkRuntimes}
        own={own}
        startAgain={startAgain}
        atHere={atHere}
        updates={updates}
        cards={cards}
        windows={windows}
        names={names}
        opens={opens}
        conversation={conversation}
        asking={matterAsks}
        commands={commands}
        searchBox={searchBox}
        runFound={runFound}
        mark={row.mark}
        compact={compact}
        coarse={coarse}
        nucleusControl={backNav.nucleusControl}
        cardTop={cardsTop}
        dictation={dictation}
        voice={voice}
        registry={registry}
      />
      <UpdateAllWhenAsked device={device} ask={matterAsks.askMatter} updates={updates} />
      {device.inApp && <DictationLayer recording={recording} />}
      <FolderChooserSheet />
      <FileSheet />
      {toastsMounted && (
        <Toaster
          theme={theme.palette.mode}
          position="top-center"
          offset={NOTICE_TOP}
          mobileOffset={NOTICE_TOP_NARROW}
          // Stacked ones read without a pointer over them.
          expand
          icons={NOTICE_ICONS}
        />
      )}
    </div>
  );
  const page = (
    <PageContexts
      quarkRuntimes={quarkRuntimes}
      shortcuts={commands.shortcuts}
      pages={pages}
      loopback={loopback}
      hand={hand}
    >
      {shell}
    </PageContexts>
  );
  // The frame's own parts (the mark's menu, the small bar, the first
  // open) are the app's own computer's in this slice: they reach it. A page
  // with no computer of its own draws them in no computer's scope.
  return here ? parts.scopeOf(here, page) : page;
}
