import { useAtomSet, useAtomValue } from "@effect/atom-react/Hooks";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { ReactNode } from "react";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useState } from "react";
import { toast } from "sonner";
import type { FinishedCard, ShownConversation } from "../sdk/desktop.ts";
import type { UnseenNotification } from "../sdk/notifications.ts";
import { type Connections, connectionOf } from "./connections.ts";
import { askerOf, useAskers } from "./hand-card/askers.ts";
import { dismissedInstallsAtom, withDismissed } from "./shell/facts.ts";
import { everyQuarkAtom } from "./shell/matter-state.ts";
import { installsAtom, noticeCardAtom, type On, unseenAtom } from "./shell/notices.ts";
import { connectionsAtom } from "./shell/registry.tsx";
import { type OpensOn, SHOWN_NOW } from "./shell/settings.ts";
import { drawUnderTheMark } from "./UnderTheMark.tsx";
import { underTheMark } from "./under-the-mark.ts";
import type { useConversationOpens } from "./use-matter-conversation.ts";
import type { usePersonOpens } from "./use-person-opens.ts";
import type { useWindowArea } from "./use-window-area.ts";
import { pageOf, type WindowId } from "./window-area.ts";
import { planReusing } from "./window-requests.ts";

type WindowArea = ReturnType<typeof useWindowArea>;

/**
 * What the small bar says besides what waits for an answer, and what it tells the
 * computers: which quark's window is in front (each computer hears its own),
 * a quark's notification and where it takes the person, a turn that ended
 * in another conversation, and the installs of every computer held. One card
 * shows at a time (`cardFor`, `underTheMark`).
 */
export function useMarkCards({
  registry,
  held,
  workspaceShows,
  inHand,
  computerOfWindow,
  conversation: { conversations },
  windows: { area, open, minimized, owner, windowed, openQuarkWindow },
  opens: { showSettings, openedForPerson },
  closeHome,
}: {
  registry: AtomRegistry.AtomRegistry;
  held: Connections;
  /** Whether the first open is over and the windows show. */
  workspaceShows: boolean;
  /** Home covers every window while it shows: a narrow window with a mouse has
   * the one behind it in front still. */
  inHand: boolean;
  /** The computer a window shows. */
  computerOfWindow(id: WindowId): string | undefined;
  conversation: ReturnType<typeof useConversationOpens>;
  windows: WindowArea;
  opens: ReturnType<typeof usePersonOpens>;
  /** Closes phone Home when the person explicitly opens a window from a card. */
  closeHome?: () => void;
}) {
  // Main hears whose window is in front: what that quark tells the person while
  // Matter is in front too is seen already. Under home in the hand none is.
  const frontWindow =
    workspaceShows &&
    !(inHand && area.home) &&
    area.active &&
    open.includes(area.active) &&
    !minimized.includes(area.active)
      ? area.active
      : null;
  // Each computer hears which of its quarks is in front, none when another
  // computer's is: what that quark tells the person is seen there alone.
  const frontQuark = frontWindow ? owner(frontWindow) : undefined;
  const frontId = frontQuark?.manifest.id ?? null;
  const frontOn = frontQuark?.computer ?? null;
  useEffect(() => {
    for (const connection of held.all) {
      const mine = connection.computer.id === frontOn ? frontId : null;
      void connection.matter.notifications.inFront(mine).catch(() => {});
    }
  }, [held, frontId, frontOn]);
  // What every computer's quarks told the person, each said by its computer while there are several.
  const unseen = useAtomValue(unseenAtom);
  const carded = useAtomValue(noticeCardAtom);
  const putCardAway = useAtomSet(noticeCardAtom);
  const clearCard = useCallback(() => putCardAway(null), [putCardAway]);
  /** A computer's name, while the page holds several; none with one. */
  const nameWhileSeveral = (computer: string) =>
    held.all.length > 1 ? connectionOf(held, computer)?.computer.name : undefined;
  /** The person saw a notification of `computer`'s: told to that computer. */
  const seenOn = (computer: string, id: string) =>
    void connectionOf(registry.get(connectionsAtom), computer)
      ?.matter.notifications.seen(id)
      .catch(() => {});
  /** A notice's source, its computer after it while there are several. */
  const saidBy = (from: string, computer: string) => {
    const name = nameWhileSeveral(computer);
    return name ? `${from} · ${name}` : from;
  };
  // A turn that ended in another conversation while Matter is in front: its
  // card, unless the window in front draws that very conversation, in the hand
  // on the page it shows.
  const [finishedCard, setFinishedCard] = useState<On<FinishedCard> | null>(null);
  // A turn's card goes with its computer: one no longer held has nothing to open.
  const finished = finishedCard && connectionOf(held, finishedCard.computer) ? finishedCard : null;
  const finishedArrived = useEffectEvent((turn: On<FinishedCard>) => {
    const inFront =
      frontWindow !== null &&
      computerOfWindow(frontWindow) === turn.computer &&
      (turn.conversation.kind === "matter"
        ? frontWindow === "conversation"
        : conversations.drawsIn(frontWindow, turn.conversation, pageOf(area, frontWindow)));
    if (!inFront) setFinishedCard(turn);
  });
  // Every computer's turns that ended, each told by its own Matter.
  useEffect(() => {
    const stops = held.all.map(({ matter, computer }) =>
      matter.onFinished((turn) => finishedArrived({ ...turn, computer: computer.id })),
    );
    return () => {
      for (const stop of stops) stop();
    };
  }, [held]);
  const dismissFailure = useAtomSet(dismissedInstallsAtom);
  // The installs of every computer the page holds, on one card.
  const { installs: unwatched, computerOf: installedOn } = useAtomValue(installsAtom);
  // Their line, once read, stays away until all that is under way is done.
  const [installsRead, setInstallsRead] = useState(false);
  if (installsRead && !unwatched) setInstallsRead(false);
  // A notification opens its quark's window at its place. A quark with no
  // window says it on its page, where the person reads and dismisses each.
  const openNotification = (unseen: On<UnseenNotification>) => {
    const { quark, notification, computer } = unseen;
    const windows = windowed.quarks.some(
      (each) => each.manifest.id === quark.id && each.computer === computer,
    );
    if (!windows) {
      closeHome?.();
      showSettings({ target: { quark: quark.id }, on: { computer } });
      return;
    }
    const plan = openedForPerson(
      openQuarkWindow(
        {
          action: "open",
          quark: quark.id,
          computer,
          item: true,
          ...(notification.place
            ? { view: notification.place.view, params: notification.place.params ?? {} }
            : {}),
        },
        planReusing,
      ),
    );
    // A place its quark no longer has keeps the notification, saying why.
    if (!plan.ok) return void toast.error(plan.failure.message);
    closeHome?.();
    seenOn(computer, unseen.id);
  };
  // Everything waiting waits until the first open is over, one plain rule: the first greeting's
  // question is answered in the conversation it opens onto, not over the agent card. Someone
  // replaying it can skip.
  const cardFor = ({
    waiting,
    installsStepAside,
  }: Pick<Parameters<typeof underTheMark>[0], "waiting" | "installsStepAside">) =>
    underTheMark({
      shows: workspaceShows,
      waiting,
      installs: unwatched,
      installsStepAside,
      installsRead,
      notification: carded && {
        ...carded,
        quark: { ...carded.quark, title: saidBy(carded.quark.title, carded.computer) },
      },
      finished: finished && {
        ...finished,
        from: saidBy(finished.from, finished.computer),
      },
    });
  return {
    unseen,
    carded,
    clearCard,
    seenOn,
    finished,
    setFinishedCard,
    installedOn,
    dismissFailure,
    readInstalls: () => setInstallsRead(true),
    openNotification,
    cardFor,
  };
}

/**
 * The small bar's card, as `cardFor` chose it, `top` pixels down the page:
 * each card's actions, the waiting dialog drawn as `waiting` draws it.
 */
export function MarkCards({
  card,
  top,
  waiting,
  cards: {
    carded,
    clearCard,
    seenOn,
    finished,
    setFinishedCard,
    installedOn,
    dismissFailure,
    readInstalls,
    openNotification,
  },
  held,
  registry,
  askToFix,
  reviewUpdates,
  opens: { openForPerson, showSettings },
  showConversation,
  closeHome,
}: {
  card: ReturnType<typeof underTheMark>;
  /** Where the page's cards start (`cardTop`). */
  top: number;
  waiting(): ReactNode;
  cards: ReturnType<typeof useMarkCards>;
  held: Connections;
  registry: AtomRegistry.AtomRegistry;
  askToFix(problem: string, on: OpensOn): void;
  reviewUpdates(quarkIds: readonly string[]): void;
  opens: ReturnType<typeof usePersonOpens>;
  showConversation(conversation: ShownConversation, on: string): void;
  /** Closes phone Home when the person explicitly opens a conversation or fix from a card. */
  closeHome?: () => void;
}) {
  // The cards are drawn in the page's body and small notices keep under them,
  // so where they start is the page's to read (waiting.css).
  useLayoutEffect(() => {
    document.documentElement.style.setProperty(
      "--mark-card-top",
      `calc(${top}px + var(--safe-top))`,
    );
  }, [top]);
  useLayoutEffect(
    () => () => void document.documentElement.style.removeProperty("--mark-card-top"),
    [],
  );
  const quarks = useAtomValue(everyQuarkAtom);
  const notified = useAskers(carded?.computer ?? "");
  const ended = useAskers(finished?.computer ?? "");
  return drawUnderTheMark(card, {
    waiting,
    installs: {
      askerOf: (id) => askerOf(quarks.find((quark) => quark.manifest.id === id)),
      openAll: () => {
        closeHome?.();
        showSettings({ target: { page: "quarks" }, on: SHOWN_NOW });
      },
      onCancel: (id) => {
        const on = installedOn.get(id);
        const matter = on === undefined ? undefined : connectionOf(held, on)?.matter;
        void matter?.quarks.cancelInstall(id).catch(() => {});
      },
      onAskToFix: (failure) => {
        const on = installedOn.get(failure.id);
        closeHome?.();
        askToFix(
          `${failure.title}: ${failure.reason}`,
          on === undefined ? SHOWN_NOW : { computer: on },
        );
      },
      onUpdate: reviewUpdates,
      // An installed quark's page; for one that isn't, the Marketplace, where
      // the computer it failed on is the one the Marketplace is of.
      openOf: (failure) => {
        const on = installedOn.get(failure.id);
        const install = failure.kind === "install";
        if (install && (on === undefined || on !== held.here?.computer.id)) return undefined;
        return () => {
          closeHome?.();
          if (install) return openForPerson("marketplace");
          showSettings({
            target: { quark: failure.quark },
            on: on === undefined ? SHOWN_NOW : { computer: on },
          });
        };
      },
      onDismiss: (ids) => dismissFailure((dismissed) => ids.reduce(withDismissed, dismissed)),
      onGone: readInstalls,
    },
    notification: {
      ...(carded ? { asker: notified.quarkOf(carded.quark.id) } : {}),
      open: () => {
        clearCard();
        if (carded) openNotification(carded);
      },
      dismiss: () => {
        clearCard();
        if (carded) seenOn(carded.computer, carded.id);
      },
      gone: clearCard,
    },
    finished: {
      ...(finished
        ? {
            asker: ended.agentOf(finished.conversation),
            name: ended.nameOf(finished.conversation),
          }
        : {}),
      open: () => {
        setFinishedCard(null);
        // Opened while its computer is still held: one gone took its card with it.
        if (finished && connectionOf(registry.get(connectionsAtom), finished.computer)) {
          closeHome?.();
          showConversation(finished.conversation, finished.computer);
        }
      },
      gone: () => setFinishedCard(null),
    },
  });
}
