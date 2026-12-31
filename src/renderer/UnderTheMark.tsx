import type { Asker } from "@matter/ui/host";
import { type FocusEvent, type ReactNode, useLayoutEffect, useRef } from "react";
import type { FinishedCard } from "../sdk/desktop.ts";
import type { UnseenNotification } from "../sdk/notifications.ts";
import { focusBack } from "../ui/focus-back.ts";
import { InstallCard } from "./InstallCard.tsx";
import { NotificationCard } from "./NotificationCard.tsx";
import type { UnderTheMark as Card } from "./under-the-mark.ts";

/** The card a person was in, as it goes. */
const cardOf = (node: EventTarget | null) =>
  node instanceof Element ? node.closest("[data-matter-overlay]") : null;

/**
 * Around one card: where the focus came into it from, which gets it back
 * when the card goes while the focus is in it, as after its ×.
 * The card is drawn elsewhere (a portal); React's focus events reach here
 * all the same.
 */
function GivesFocusBack({ children }: { children: ReactNode }) {
  const from = useRef<Element | null>(null);
  const inside = useRef(false);
  // Before the card leaves the page, while the focus is still in it.
  useLayoutEffect(
    () => () => {
      if (inside.current) focusBack(from.current);
    },
    [],
  );
  const onFocus = (event: FocusEvent) => {
    const came = event.relatedTarget;
    if (!(came instanceof Node && cardOf(event.target)?.contains(came)))
      from.current = came instanceof Element ? came : null;
    inside.current = true;
  };
  const onBlur = (event: FocusEvent) => {
    const to = event.relatedTarget;
    // The exit animation makes the card inert before removing it. Chromium
    // blurs its button then, so return the focus before it falls to the page.
    const card = cardOf(event.target);
    if (to === null && card instanceof HTMLElement && card.inert) {
      inside.current = false;
      focusBack(from.current);
      return;
    }
    if (!(to instanceof Node && cardOf(event.target)?.contains(to))) inside.current = false;
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only hears where the focus goes in the card it holds, which draws its own controls
    <div style={{ display: "contents" }} onFocus={onFocus} onBlur={onBlur}>
      {children}
    </div>
  );
}

/** What each card does, as Matter's page answers it. */
export interface UnderTheMarkActions {
  /** The waiting dialog, drawn as it is. */
  waiting(): ReactNode;
  installs: Pick<
    Parameters<typeof InstallCard>[0],
    | "onCancel"
    | "onAskToFix"
    | "onUpdate"
    | "openOf"
    | "openAll"
    | "askerOf"
    | "onDismiss"
    | "onGone"
  >;
  notification: {
    /** Whose it is, by its ring in the hand. */
    asker?: Asker;
    open(notification: UnseenNotification): void;
    dismiss(notification: UnseenNotification): void;
    gone(): void;
  };
  finished: {
    asker?: Asker;
    /** Its conversation's own name, which the hand's line has over what it says. */
    name?: string | undefined;
    open(finished: FinishedCard): void;
    gone(): void;
  };
}

/** The one card on the small bar (`underTheMark`), drawn: called as the page
 * draws, with no component of its own to draw again at each push. */
export function drawUnderTheMark(card: Card, actions: UnderTheMarkActions) {
  switch (card.kind) {
    case "none":
      return null;
    case "waiting":
      return actions.waiting();
    case "failedInstall":
    case "installing":
      return (
        <GivesFocusBack key="installs">
          <InstallCard installs={card.installs} {...actions.installs} />
        </GivesFocusBack>
      );
    case "notification": {
      const { notification } = card;
      const { asker, open, dismiss, gone } = actions.notification;
      const { title, body } = notification.notification;
      return (
        <GivesFocusBack key={`notification:${notification.id}`}>
          <NotificationCard
            label={`${notification.quark.title}: ${title}`}
            title={title}
            who={notification.quark.title}
            about={body}
            {...(asker ? { asker } : {})}
            onOpen={() => open(notification)}
            onDismiss={() => dismiss(notification)}
            onGone={gone}
          />
        </GivesFocusBack>
      );
    }
    case "finished": {
      const { finished } = card;
      const { asker, name, open, gone } = actions.finished;
      return (
        <GivesFocusBack key={`finished:${finished.id}`}>
          <NotificationCard
            kind="finished"
            label={`${finished.from}: ${finished.line}`}
            title={finished.from}
            about={finished.line}
            {...(name ? { name } : {})}
            {...(asker ? { asker } : {})}
            onOpen={() => open(finished)}
            onDismiss={gone}
            onGone={gone}
          />
        </GivesFocusBack>
      );
    }
  }
}
