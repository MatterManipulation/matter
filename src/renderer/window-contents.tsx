import { KeptPerComputer, ListState } from "@matter/ui/host";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { lazy, Suspense } from "react";
import { toast } from "sonner";
import { AwayWindow, NoComputerWindow } from "./AwayWindow.tsx";
import { Conversation } from "./Conversation.tsx";
import { type Connections, connectionOf, isKept } from "./connections.ts";
import { KeptOrAway } from "./KeptConversation.tsx";
import { OnTheComputer } from "./on-the-computer.tsx";
import type { useQuarkRuntimes } from "./QuarkLoaders.tsx";
import { QuarkWindowView } from "./QuarkWindowView.tsx";
import { firstNeed } from "./quark-page-helpers.ts";
import { showing } from "./quark-runtime.tsx";
import { QuarkOnScreen } from "./SeenQuarks.tsx";
import { SetupCard } from "./SetupCard.tsx";

const LazySettingsWindow = lazy(() =>
  import("./SettingsWindow.tsx").then((m) => ({ default: m.SettingsWindow })),
);
const LazyMarketplaceWindow = lazy(() =>
  import("./MarketplaceWindow.tsx").then((m) => ({ default: m.MarketplaceWindow })),
);

import type { OpensOn } from "./shell/settings.ts";
import { unreachedOf, unreadOf } from "./spans-line.ts";
import type { useUpdates } from "./Updates.tsx";
import type { useComputerParts } from "./use-computer-parts.tsx";
import type { useLook } from "./use-look.ts";
import type { useAskMatter, useConversationOpens } from "./use-matter-conversation.ts";
import type { usePersonOpens } from "./use-person-opens.ts";
import type { useWindowArea } from "./use-window-area.ts";
import { wayBackOf } from "./way-back.ts";
import type { WindowId } from "./window-area.ts";

/**
 * What each window draws (`WindowContents`), as this draw has it:
 * Settings, the Marketplace, Matter's conversation of the computer it shows,
 * and a quark's window in its computer's scope, or where that computer
 * stands while it is away.
 */
export function windowContents({
  registry,
  held,
  knownComputers,
  atHere,
  frames,
  replayOnboarding,
  startAgain,
  openExternal,
  windows: {
    area,
    away,
    locationOf,
    owner,
    windowed,
    openQuarkWindow,
    openPlace,
    close: closeWindow,
    navigate: navigateWindow,
    name: nameWindow,
  },
  parts: { matterShown, clearedAway, scopeOf, peersOf, reading, standing, startAgainOn },
  quarkRuntimes: { runtimes, clientOf, saidQuarks, keptQuarks, quarks, markViewFailure },
  look: { appearance, changeAppearance, setPreview, backgrounds },
  updates: { applying, updateActions, updatable, reviewUpdate },
  asking: { askMatter, askToFix, fixOn },
  opens: { openedForPerson, showQuark, showSettings },
  conversation: { conversationFocus, conversations, showConversation },
}: {
  registry: AtomRegistry.AtomRegistry;
  held: Connections;
  /** The computers a window may be of, once known. */
  knownComputers: ReadonlySet<string> | null;
  /** Where what is this computer's opens. */
  atHere: OpensOn;
  /** The windows as this draw placed them (`windowView`). */
  frames: readonly { readonly id: WindowId; readonly onScreen: boolean }[];
  /** The first open again, which Settings offers on a page with a computer of its own. */
  replayOnboarding: () => void;
  /** Start again for a quark of this computer's. */
  startAgain(quarkId: string): unknown;
  openExternal(url: string): void;
  windows: ReturnType<typeof useWindowArea>;
  parts: ReturnType<typeof useComputerParts>;
  quarkRuntimes: ReturnType<typeof useQuarkRuntimes>;
  look: ReturnType<typeof useLook>;
  updates: ReturnType<typeof useUpdates>;
  asking: ReturnType<typeof useAskMatter>;
  opens: ReturnType<typeof usePersonOpens>;
  conversation: ReturnType<typeof useConversationOpens>;
}) {
  const here = held.here;
  return (id: WindowId) => {
    // Settings draws the device's pages, and one computer's others through
    // its connection, the one it is at (`settingsComputerAtom`).
    if (id === "settings")
      return (
        <Suspense fallback={null}>
          <LazySettingsWindow
            scope={scopeOf}
            shown={frames.some((frame) => frame.id === "settings" && frame.onScreen)}
            appearance={appearance}
            changeAppearance={changeAppearance}
            previewAppearance={setPreview}
            backgrounds={backgrounds}
            replayOnboarding={here ? replayOnboarding : undefined}
            askToFix={askToFix}
            askMatter={askMatter}
            updating={{ applying, ...updateActions }}
            showConversation={showConversation}
          />
        </Suspense>
      );
    // The Marketplace is the app's own computer's in this slice; none on a
    // page with no computer of its own. Matter's conversation is any
    // computer's (`matterShown`).
    if (id === "marketplace" && !here)
      return (
        <ListState>
          <OnTheComputer act="Open the Marketplace" />
        </ListState>
      );
    if (id === "marketplace" && here)
      return scopeOf(
        here,
        <Suspense fallback={null}>
          <LazyMarketplaceWindow
            marketplaces={here.matter.marketplaces}
            quarks={here.matter.quarks}
            platform={here.matter.machine}
            onOpen={(quarkId) => {
              if (windowed.quarks.some((quark) => quark.manifest.id === quarkId)) {
                const result = openedForPerson(openQuarkWindow({ action: "open", quark: quarkId }));
                if (!result.ok) toast.error(result.failure.message);
              } else if (quarks.some((quark) => quark.manifest.id === quarkId)) {
                showQuark(quarkId);
              } else showSettings({ target: { page: "quarks" }, on: atHere });
            }}
            onAsk={(draft) => askMatter(atHere, draft)}
            openExternal={openExternal}
          />
        </Suspense>,
      );
    // Matter's conversation is the one of the computer it shows, drawn in that computer's scope.
    if (id === "conversation") {
      const shown =
        matterShown.kind === "away" ? (
          <KeptOrAway computer={matterShown.computer} window={id} />
        ) : matterShown.kind === "on" && clearedAway(matterShown.connection) ? (
          <KeptOrAway computer={matterShown.connection.computer.id} window={id} />
        ) : matterShown.kind === "nowhere" ? (
          <NoComputerWindow />
        ) : (
          scopeOf(
            matterShown.connection,
            // Another computer's is another conversation: nothing this one held
            // (a send waiting, its place) is drawn over it.
            <div className="conversation-window" key={matterShown.connection.computer.id}>
              <Conversation focus={conversationFocus} openExternal={openExternal} />
            </div>,
          )
        );
      // What the person was in the middle of on each computer (a side
      // question, a half-typed answer) waits there while another's shows.
      return <KeptPerComputer computers={knownComputers}>{shown}</KeptPerComputer>;
    }
    const framed = owner(id);
    const keptOr = (computer: string | undefined) =>
      computer === undefined ? (
        <AwayWindow computer={computer} />
      ) : (
        <KeptOrAway computer={computer} window={id} location={locationOf(id)} />
      );
    if (!framed) return away(id) ? keptOr(area.computers[id]) : null;
    // Its quark as the device kept it, its computer not answered yet in this
    // run of the page: its frame is drawn, and this says why nothing is in it,
    // under the conversation it drew last where the phone kept that.
    if (isKept(framed)) return keptOr(framed.computer);
    const quark = framed;
    const connection = connectionOf(held, quark.computer);
    if (!connection) return null;
    // Away, a window whose quark can only wait to start (as its computer last
    // said it) waits for nothing: it says where that computer stands, as one
    // cleared while away does, unless it came there from where it last drew,
    // which it offers (`AwayPlace`).
    if (
      clearedAway(connection) ||
      (connection.state.kind === "away" &&
        !wayBackOf(registry, id) &&
        showing(quark, runtimes[quark.installation], { mode: "view", window: id }).kind ===
          "loading")
    )
      return keptOr(quark.computer);
    // Another computer's quark: started again, updated and set up there.
    const ownQuark = connection === here;
    // What it can't read: its head's line, and what its quark is told isn't reached.
    const unread = unreadOf(quark, saidQuarks, runtimes, held, { ...standing, kept: keptQuarks });
    const view = (
      <QuarkWindowView
        id={id}
        quark={quark}
        runtime={runtimes[quark.installation]}
        client={clientOf(quark.installation)}
        location={locationOf(id)}
        navigate={navigateWindow}
        open={openPlace}
        readsEverywhere={reading.has(id)}
        peers={peersOf(
          id,
          quark,
          connection,
          frames.some((frame) => frame.id === id && frame.onScreen),
          unreachedOf(unread),
        )}
        close={closeWindow}
        // Matter's agent on the quark's own computer fixes it.
        onAskToFix={fixOn(quark.computer)}
        onStartAgain={ownQuark ? startAgain : startAgainOn(connection)}
        {...(ownQuark && updatable.has(quark.manifest.id) ? { onUpdate: reviewUpdate } : {})}
        name={nameWindow}
        drawn={conversations.drawn}
        onViewFailure={markViewFailure}
      />
    );
    // Every quark window says the same thing while the quark still needs setting up. The view
    // keeps its place in one wrapper as the card comes and goes, so it isn't drawn anew.
    const setup = ownQuark ? firstNeed(quark) : undefined;
    const drawn = (
      <div className="quark-window">
        {setup && (
          <SetupCard
            quark={quark}
            need={setup.need}
            onSetUp={() => showQuark(quark.manifest.id, setup.place.tab, setup.place.row)}
          />
        )}
        {view}
      </div>
    );
    // On screen, it holds its lease in its computer's count. Every window is
    // drawn in the same shape whichever computer it is on, so one that
    // changes computer at the same source keeps what its code mounted.
    const onScreen = frames.some((frame) => frame.id === id && frame.onScreen);
    return scopeOf(
      connection,
      <QuarkOnScreen id={quark.manifest.id} onScreen={onScreen}>
        {drawn}
      </QuarkOnScreen>,
    );
  };
}
