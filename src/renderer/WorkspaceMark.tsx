import { useAtom } from "@effect/atom-react/Hooks";
import { askInFront, useHand } from "@matter/ui/host";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import type { ThemePalette } from "../sdk/appearance.ts";
import type { DesktopBridge } from "../sdk/desktop.ts";
import type { DictationState } from "../sdk/dictation.ts";
import type { paletteActs, useCommands } from "./Commands.tsx";
import type { PlacedState } from "./connections.ts";
import { OpenWindows } from "./HandHome.tsx";
import { usedQuarks } from "./home-tiles.ts";
import type { useMarkCards } from "./MarkCards.tsx";
import { MatterMenu } from "./MatterMenu.tsx";

import { headline, markHeading, matterStatus, setupNeeds } from "./matter-status.tsx";
import { Nucleus, type NucleusControl } from "./Nucleus.tsx";
import type { useFirstOpen } from "./onboarding/use-first-open.ts";
import type { PaletteTarget } from "./palette/entries.ts";
import { PublishedPaletteView } from "./palette/Palette.tsx";
import type { useQuarkRuntimes } from "./QuarkLoaders.tsx";
import type { OpensOn } from "./shell/settings.ts";
import { SHOWN_NOW } from "./shell/settings.ts";
import type { stageWindows } from "./stage-windows.ts";
import type { useUpdates } from "./Updates.tsx";

import type { underTheMark } from "./under-the-mark.ts";
import { useBarSwipe } from "./use-bar-touch.ts";
import type { useAskMatter, useConversationOpens } from "./use-matter-conversation.ts";
import type { usePersonOpens } from "./use-person-opens.ts";
import type { useTitleRow } from "./use-title-row.ts";
import { openWindowsShownAtom, personOpenedAtom, type useWindowArea } from "./use-window-area.ts";
import type { useWaitingAsks } from "./WaitingCard.tsx";
import { TitleIcon } from "./WindowFrame.tsx";
import { answeredIn, farAskOf, shownAskOf, type WaitingItem } from "./waiting.ts";
import { rearranged, type WindowId } from "./window-area.ts";
import { titleText } from "./window-places.ts";
import { planOneAtATime } from "./window-requests.ts";

/** Whether a row of the bar opens no window: a look, how windows sit, a
 * quark's operation, or a quark's command that runs something, found by
 * search or run as such. */
const opensNothing = (target: PaletteTarget): boolean =>
  ["theme", "background", "layout", "operation", "commandRun"].includes(target.kind) ||
  (target.kind === "command" && target.command.action.kind === "run");

/**
 * Matter's mark and its bar: the galaxy that says what Matter is doing
 * (an agent at work, something waiting, a notification, trouble, updates);
 * the bar's field over everything Matter and its quarks offer, which asks
 * Matter too; under it while nothing is typed, the menu: quarks, Matter's
 * status, its conversations, layouts and Matter's own windows. Compact, the
 * menu is home instead, with its windows and its own search. In the hand,
 * holding the mark shows the open windows, and a finger's way along the bar
 * goes from one to the next.
 */
export function WorkspaceMark({
  palette,
  first: { firstOpen, onboarding, markHidden, workspaceShows },
  agentsWork,
  waitingAsks: { waiting, dialog },
  dialogItems,
  onCard,
  card,
  visible,
  drawnFront,
  frameState,
  quarkRuntimes: { runtimes, quarks },
  own,
  startAgain,
  atHere,
  updates: { label, showUpdates, reviewUpdates, updatable },
  cards: { unseen, openNotification },
  windows: {
    area,
    change: changeArea,
    open,
    layout,
    windowed,
    openQuarkWindow,
    raise: raiseWindow,
    close: closeWindow,
  },
  names: { title, titleParts },
  opens: { openedForPerson, showQuark, openSettings, openForPerson },
  conversation: { openConversation, showConversation, conversations, placeOf },
  asking: { askMatter, sendToMatter, askToFix },
  commands: { command, paletteUses },
  searchBox,
  runFound,
  mark,
  compact,
  coarse,
  nucleusControl,
  cardTop,
  dictation,
  voice,
  registry,
}: {
  palette: ThemePalette;
  first: ReturnType<typeof useFirstOpen>;
  /** Whether any computer's agent works now, Matter's own or a quark's. */
  agentsWork: boolean;
  waitingAsks: ReturnType<typeof useWaitingAsks>;
  /** What the waiting dialog shows (`cardItems`). */
  dialogItems: readonly WaitingItem[];
  /** Of those, what its card says now; none while it doesn't show. */
  onCard: readonly WaitingItem[];
  /** The small bar's card (`underTheMark`). */
  card: ReturnType<typeof underTheMark>;
  /** The open windows drawn. */
  visible: readonly WindowId[];
  /** The window drawn on top of those on screen. */
  drawnFront: WindowId | null;
  /** Matter's state as the frame draws it. */
  frameState: PlacedState;
  quarkRuntimes: ReturnType<typeof useQuarkRuntimes>;
  /** The page's own computer's bridge, if it has one. */
  own: DesktopBridge | undefined;
  /** Start again for a quark of this computer's. */
  startAgain: Parameters<typeof matterStatus>[4];
  atHere: OpensOn;
  updates: ReturnType<typeof useUpdates>;
  cards: ReturnType<typeof useMarkCards>;
  windows: ReturnType<typeof useWindowArea>;
  names: ReturnType<typeof stageWindows>;
  opens: ReturnType<typeof usePersonOpens>;
  conversation: ReturnType<typeof useConversationOpens>;
  asking: ReturnType<typeof useAskMatter>;
  commands: ReturnType<typeof useCommands>;
  searchBox: ReturnType<typeof paletteActs>["searchBox"];
  runFound: ReturnType<typeof paletteActs>["runFound"];
  /** Where the mark sits in the title row. */
  mark: ReturnType<ReturnType<typeof useTitleRow>["withFit"]>["mark"];
  compact: boolean;
  /** Whether the page is used under a finger. */
  coarse: boolean;
  nucleusControl: React.RefObject<NucleusControl | null>;
  /** Where the page's cards start. */
  cardTop: number;
  dictation: DictationState;
  /** Dictation's level as it listens. */
  voice(): number;
  registry: AtomRegistry.AtomRegistry;
}): ReactNode {
  // Any agent at work on any computer, Matter's own or one of a quark's: the
  // galaxy is a black hole.
  const working = firstOpen.preparing || agentsWork;
  // Something waits for the person: the galaxy is a pulsar, once the first open is over.
  const asking = waiting.length > 0 && onboarding.step === "done";
  const hand = useHand();
  const inHand = mark.at === "bar";
  const [windowsShown, setWindowsShown] = useAtom(openWindowsShownAtom);
  /** The quark whose tile asks which of its windows to go to. */
  const [asked, setAsked] = useState<{ readonly id: string; readonly name: string }>();
  /** A quark's open windows, on any computer, the last used first. */
  const windowsOf = (quarkId: string) =>
    open
      .filter((id) => area.quarks[id]?.quarkId === quarkId)
      .toSorted((a, b) => area.recent.indexOf(b) - area.recent.indexOf(a));
  /** An open window in a sheet of them, but for how that one says it. */
  const rowOf = (id: WindowId) => {
    const title = titleParts(id);
    return {
      id,
      name: titleText(title),
      icon: title.icon && <TitleIcon icon={title.icon} />,
      computer: title.computer,
    };
  };
  /** Brings an open window forward, over home too. */
  const goTo = (id: WindowId) => {
    setWindowsShown(false);
    setAsked(undefined);
    nucleusControl.current?.close();
    raiseWindow(id);
    registry.set(personOpenedAtom, id);
  };
  useBarSwipe(inHand && workspaceShows && !windowsShown && !asked, (way) => {
    // From home, either way is back to the window in front.
    const at = drawnFront ? open.indexOf(drawnFront) : -1;
    const to = open[nucleusControl.current?.shown() ? at : at + way];
    if (at < 0 || !to) return;
    hand.touched("tap");
    goTo(to);
  });
  // So it is, in red, while the card says an install failed.
  const failed = card.kind === "failedInstall" && ("failed" as const);
  const restartQuarks = () =>
    void own?.quarks.restart().then((change) => {
      if (!change.ok) toast.error(change.problem.message);
    });
  const summary = matterStatus(
    frameState,
    runtimes,
    restartQuarks,
    showQuark,
    startAgain,
    (problem) => askToFix(problem, atHere),
    {
      offered: updatable,
      review: reviewUpdates,
    },
  );
  const needs = setupNeeds(quarks);
  const health = headline(summary, needs);
  const newest = unseen.at(-1);
  const heading = markHeading(health, waiting[0], newest);
  const nucleus = (
    <Nucleus
      palette={palette}
      label={
        heading.attention || summary.tone === "active"
          ? `Matter: ${heading.line}`
          : label
            ? `Matter: ${label}`
            : "Matter"
      }
      updates={Boolean(label)}
      working={working}
      waiting={failed || asking}
      notified={unseen.length > 0}
      trouble={health.attention ? (health.tone === "danger" ? "danger" : "warn") : undefined}
      place={mark}
      fills={compact}
      finger={coarse}
      control={nucleusControl}
      cardTop={cardTop}
      // Where home is the root, whether it shows is kept with the windows.
      {...(compact
        ? {
            kept: {
              shown: area.home,
              keep: (home: boolean) =>
                changeArea((current) => (current.home === home ? current : { ...current, home })),
            },
          }
        : {})}
      hidden={markHidden}
      menu={workspaceShows}
      // The empty screen's menu steps aside for a card, in its place.
      empty={visible.length === 0 && card.kind === "none"}
      command={command}
      dictation={
        dictation.card.kind === "listening" || dictation.card.kind === "writing"
          ? dictation.card.kind
          : undefined
      }
      voice={voice}
      {...(inHand
        ? {
            onHold: () => {
              hand.touched("tap");
              setWindowsShown(true);
            },
          }
        : {})}
    >
      {(close, handOver) => {
        const menu = (
          <MatterMenu
            summary={summary}
            heading={heading}
            needs={needs}
            open={(quarkId) => open.some((id) => area.quarks[id]?.quarkId === quarkId)}
            arrangement={layout}
            onArrangement={(value) => changeArea((current) => rearranged(current, value))}
            // A tile brings its quark's window forward, wherever that window
            // is and on whichever computer, at any width (`planOneAtATime`).
            onQuark={(quarkId) => {
              const opened = openQuarkWindow({ action: "open", quark: quarkId }, planOneAtATime);
              openedForPerson(opened);
              // Home in the hand shows those used last: a tile's press is remembered as a search's.
              if (inHand && opened.ok)
                paletteUses.pick(`quark:${opened.quark.computer}\n${quarkId}`);
            }}
            // What a tile says it opens is where its press lands: the same plan.
            tileOn={(quarkId) => {
              const plan = planOneAtATime(
                area,
                { action: "open", quark: quarkId },
                { layout: area.arrangement, quarks: windowed },
              );
              return plan.ok ? plan.quark.computer : undefined;
            }}
            onSetUp={(quarkId, tab, row) => showQuark(quarkId, tab, row)}
            onSettings={openSettings}
            onMarketplace={() => openForPerson("marketplace")}
            onConversation={() => openConversation(SHOWN_NOW)}
            onActiveConversation={showConversation}
            // Its asks are on the card: the press brings the card up at the oldest.
            onFarAsk={(root, computer) => {
              const item = farAskOf(dialogItems, root, computer);
              if (item) dialog.pick(item.id);
            }}
            conversationName={(conversation) => {
              if (conversation.kind === "matter") return "Matter";
              const id = open.find((id) => conversations.drawsIn(id, conversation));
              return id && titleParts(id).place ? title(id) : undefined;
            }}
            onAddQuarks={() => askMatter(SHOWN_NOW)}
            {...(waiting.length
              ? {
                  onWaiting: () =>
                    dialogItems.length ? dialog.show() : openConversation(SHOWN_NOW),
                }
              : {})}
            // One asked in a conversation is answered there, any other on its card.
            asks={dialogItems.map((item) => {
              const where = answeredIn(item);
              return {
                item,
                show: () => {
                  if (!where) return dialog.pick(item.id);
                  askInFront(item.computer, shownAskOf(item));
                  showConversation(where, item.computer);
                },
              };
            })}
            {...(heading.lead === "notification" && newest
              ? { onNotification: () => openNotification(newest) }
              : {})}
            updates={label}
            onUpdates={showUpdates}
            // What the menu opens takes the focus: on a phone home's close is the same.
            close={handOver}
            home={
              compact
                ? {
                    windows: open.map((id) => ({
                      id,
                      title: titleParts(id),
                      front: id === drawnFront,
                      computer: area.computers[id],
                    })),
                    onWindow: (id) => {
                      raiseWindow(id);
                      registry.set(personOpenedAtom, id);
                    },
                    onClose: closeWindow,
                    ...(inHand
                      ? {
                          hand: {
                            waiting,
                            onCard,
                            onItem: (item: WaitingItem) =>
                              dialogItems.some(({ id }) => id === item.id)
                                ? dialog.pick(item.id)
                                : openConversation(SHOWN_NOW),
                            isPlaced: (conversation, computer) =>
                              conversation.kind === "matter" ||
                              placeOf(conversation, computer) !== undefined,
                            asksWhich: (id, name) => {
                              const several = windowsOf(id).length > 1;
                              if (several) setAsked({ id, name });
                              return several;
                            },
                            used: usedQuarks(area, paletteUses.uses),
                          },
                        }
                      : {}),
                    search: (
                      <PublishedPaletteView
                        {...searchBox}
                        dock={{
                          hand: inHand,
                          onAsk: (words) => {
                            close();
                            askMatter(SHOWN_NOW, words);
                          },
                        }}
                        onRun={(entry, action) => {
                          close();
                          runFound(entry, action);
                        }}
                        onClose={close}
                      />
                    ),
                  }
                : undefined
            }
          />
        );
        // On a phone the menu is home, with its own search; elsewhere it is
        // the bar's, under the bar's field.
        return compact ? (
          menu
        ) : (
          <PublishedPaletteView
            {...searchBox}
            bar={{
              rest: menu,
              // Words go to Matter at once; with none, its window, the cursor in its box.
              onAsk: (words) => {
                handOver();
                if (words) sendToMatter(SHOWN_NOW, words);
                else askMatter(SHOWN_NOW);
              },
            }}
            onRun={(entry, action) => {
              // What opens nothing leaves the focus where it was before the bar.
              if (opensNothing(action.target)) close();
              else handOver();
              runFound(entry, action, true);
            }}
            onClose={close}
          />
        );
      }}
    </Nucleus>
  );
  return (
    <>
      {nucleus}
      {windowsShown && inHand && (
        <OpenWindows
          windows={open.map((id) => {
            const { quark, place } = titleParts(id);
            return {
              ...rowOf(id),
              title: place ?? quark,
              under: place && quark,
              front: id === drawnFront,
            };
          })}
          onWindow={goTo}
          onCloseWindow={closeWindow}
          onClose={() => setWindowsShown(false)}
        />
      )}
      {asked && inHand && (
        <OpenWindows
          quark={asked.name}
          windows={windowsOf(asked.id).map((id, at) => {
            const { quark, place } = titleParts(id);
            const [title = quark, ...under] = place?.split(" · ") ?? [];
            return {
              ...rowOf(id),
              title,
              under: under.join(" · ") || (at === 0 ? "Last used" : undefined),
            };
          })}
          onWindow={goTo}
          onCloseWindow={closeWindow}
          onClose={() => setAsked(undefined)}
        />
      )}
    </>
  );
}
