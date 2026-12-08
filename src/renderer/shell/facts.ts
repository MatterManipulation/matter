import * as Equal from "effect/Equal";
import * as Result from "effect/Result";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Stream from "effect/Stream";
import type { AgentBridge, AgentWaiting, QuarkAgentActivity } from "../../agent/bridge.ts";
import type { PageUpdatesView } from "../../contract/channels.ts";
import type { ConfirmationRequest } from "../../sdk/confirmations.ts";
import type { DesktopBridge, QuarksSnapshot } from "../../sdk/desktop.ts";
import type { DictationState } from "../../sdk/dictation.ts";
import type { MarketplacesSnapshot } from "../../sdk/marketplace.ts";
import type { NotificationsView, UnseenNotification } from "../../sdk/notifications.ts";
import { type WaitingItem, waitingItems } from "../waiting.ts";
import { agentReportedAtom, agentViewOfAtom } from "./agent.ts";
import { latest, type Pushes, pushed, refusal, said, valueOr } from "./main.ts";
import { agentBridgeAtom, connectionsAtom, hereOf, matterOn } from "./registry.tsx";

/** What each computer's Matter pushes, one atom per fact and computer
 * (`pushed`), over that computer's connection: each is heard over one
 * subscription, and read wherever it is drawn. Matter's state is
 * `matter-state.ts`'s. A fact with nowhere to say its read was refused reads
 * as nothing until a push (`valueOr`); one of a computer the page holds no
 * connection to, as nothing at all. */

/** A computer the page holds no connection to says nothing. */
const SILENT: Pushes<never> = { snapshot: () => new Promise(() => {}), subscribe: () => () => {} };

/** A channel of `computer`'s Matter, silent while the page holds no connection to it. */
const onComputer =
  <T>(pick: (matter: DesktopBridge) => Pushes<T>) =>
  (computer: string) =>
  (get: Atom.AtomContext): Pushes<T> => {
    const matter = matterOn(get, computer);
    return matter ? pick(matter) : SILENT;
  };

const NO_CONFIRMATIONS: readonly ConfirmationRequest[] = [];
/** The requests a computer's Matter holds for the person, oldest first. */
const confirmationsFactAtom = Atom.family((computer: string) =>
  pushed(onComputer((matter) => matter.confirmations)(computer)),
);
export const confirmationsAtom = Atom.family((computer: string) =>
  valueOr(confirmationsFactAtom(computer), NO_CONFIRMATIONS),
);

const NO_NOTIFICATIONS: NotificationsView = { unseen: [], allowed: {} };
/** What a computer's quarks told the person that they haven't seen, and whom they let notify them. */
export const notificationsAtom = Atom.family((computer: string) =>
  valueOr(pushed(onComputer((matter) => matter.notifications)(computer)), NO_NOTIFICATIONS),
);

/** The notification a computer's Matter said to show while Matter is in front. */
const shownNotificationAtom = Atom.family((computer: string) =>
  Atom.keepAlive(
    Atom.writable(
      (get): UnseenNotification | null => {
        const matter = matterOn(get, computer);
        if (matter) get.addFinalizer(matter.notifications.onShow((unseen) => get.setSelf(unseen)));
        return null;
      },
      (ctx, put: null) => ctx.setSelf(put),
    ),
  ),
);
/** The notification on the card under the mark: the one that arrived last
 * while Matter was in front, until it is seen, here or anywhere. Written
 * with null to put the card away. */
export const notificationCardAtom = Atom.family((computer: string) =>
  Atom.writable(
    (get) => {
      const card = get(shownNotificationAtom(computer));
      return card && get(notificationsAtom(computer)).unseen.some((unseen) => unseen.id === card.id)
        ? card
        : null;
    },
    (ctx, put: null) => ctx.set(shownNotificationAtom(computer), put),
  ),
);

const quarkChanges = Atom.family((computer: string) =>
  pushed<QuarksSnapshot>(onComputer((matter) => matter.quarks)(computer)),
);
/** A computer's installs, updates and removals as its Matter last reported them; undefined until it has. */
export const quarkChangesAtom = Atom.family((computer: string) =>
  valueOr(quarkChanges(computer), undefined),
);
/** The failed installs the person dismissed, by ID, while Matter's window
 * runs: the card under the mark and Settings → Quarks hide them alike. (In
 * an object: an atom made from a set would read it as a stream of values.) */
const NONE_DISMISSED: { readonly ids: ReadonlySet<string> } = { ids: new Set() };
export const dismissedInstallsAtom = Atom.keepAlive(Atom.make(NONE_DISMISSED));
/** `dismissed` with the failed install `id` dismissed too. */
export const withDismissed = (dismissed: { readonly ids: ReadonlySet<string> }, id: string) => ({
  ids: new Set([...dismissed.ids, id]),
});
/** `dismissed` without `id`: a person's new attempt that failed so shows again,
 * though the installer keeps the ID of a failure repeated word for word. */
export const withoutDismissed = (dismissed: { readonly ids: ReadonlySet<string> }, id: string) => ({
  ids: new Set([...dismissed.ids].filter((each) => each !== id)),
});
/** Why a computer's Matter refused to say them, while that stands. */
export const quarkChangesUnreadAtom = Atom.family((computer: string) =>
  Atom.map(quarkChanges(computer), refusal),
);

const marketplaces = Atom.family((computer: string) =>
  pushed<MarketplacesSnapshot>(onComputer((matter) => matter.marketplaces)(computer)),
);
/** A computer's marketplaces as its Matter lists them, every change pushed
 * whoever asked; undefined until it has said. */
export const marketplacesAtom = Atom.family((computer: string) =>
  valueOr(marketplaces(computer), undefined),
);
/** Why it refused to say them, while that stands. */
export const marketplacesUnreadAtom = Atom.family((computer: string) =>
  Atom.map(marketplaces(computer), refusal),
);

/** A computer's Matter's own updates; undefined until it has said. */
export const updatesAtom = Atom.family((computer: string) =>
  valueOr(
    pushed<PageUpdatesView>(
      onComputer((matter) => matter.updates as Pushes<PageUpdatesView>)(computer),
    ),
    undefined,
  ),
);

const QUIET: DictationState = {
  card: { kind: "none" },
  model: { kind: "absent" },
  key: { choice: "either" },
  available: true,
};
/** Dictation's state as the app's own computer publishes it: dictation is
 * its alone (its microphone, its model), and quiet on a page with none. */
export const dictationAtom = valueOr(
  pushed((get) => hereOf(get)?.matter.dictation ?? SILENT),
  QUIET,
);

/** A channel of a computer's agents, or none without them: it pushes nothing. */
const ofAgent =
  <T>(pick: (agent: AgentBridge) => Pushes<T>, none: T) =>
  (computer: string) =>
  (get: Atom.AtomContext): Pushes<T> => {
    const agent = get(agentBridgeAtom(computer));
    return agent ? pick(agent) : { snapshot: async () => none, subscribe: () => () => {} };
  };

const NO_WAITING: AgentWaiting[] = [];
/** What a computer's quarks' agents ask the person. */
const quarkWaitingFactAtom = Atom.family((computer: string) =>
  pushed(ofAgent((agent) => agent.quarkAgents, NO_WAITING)(computer)),
);
const quarkWaitingAtom = Atom.family((computer: string) =>
  valueOr(quarkWaitingFactAtom(computer), NO_WAITING),
);

const NO_ACTIVITY: QuarkAgentActivity[] = [];
/** A computer's quark conversations and their activity as last said, and
 * the agents' bridge that said it: over the connection before, it is what
 * that computer said before it went. */
const quarkActivityHeardAtom = Atom.family((computer: string) =>
  latest((get) => {
    const agent = get(agentBridgeAtom(computer));
    const told = agent ? said(agent.quarkActivity) : Stream.succeed(Result.succeed(NO_ACTIVITY));
    return Stream.map(told, (result) => ({ over: agent, result }));
  }, undefined),
);
/** A computer's quark conversations and their activity, for the mark and its
 * menu: none while its read is refused. */
export const quarkActivityAtom = Atom.family((computer: string) =>
  Atom.map(quarkActivityHeardAtom(computer), (heard) =>
    heard && Result.isSuccess(heard.result) ? heard.result.success : NO_ACTIVITY,
  ),
);
/** Whether a computer's quark activity has answered over the connection the
 * page holds now: back from away, what was held from before has not. */
export const quarkActivityAnsweredAtom = Atom.family((computer: string) =>
  Atom.readable(
    (get) => get(quarkActivityHeardAtom(computer))?.over === get(agentBridgeAtom(computer)),
  ),
);

/** The message box reads these flags directly from dictation's fact: the
 * same object until one changes, so a download's progress or a heard word
 * draws no box. */
export const dictationViewAtom = Atom.withEquality(
  Atom.map(dictationAtom, (state) => ({
    on: state.available && "choice" in state.key && state.key.choice !== "off",
    listening: state.card.kind === "listening",
    writing: state.card.kind === "writing",
  })),
  Equal.equals,
);

/** Everything waiting for the person on every computer the page holds,
 * oldest first: each item its computer's, answered there. */
export const waitingAtom = Atom.readable((get): readonly WaitingItem[] =>
  get(connectionsAtom)
    .all.flatMap(({ computer: { id }, matter }) =>
      waitingItems(
        id,
        get(confirmationsAtom(id)),
        get(agentViewOfAtom(id))?.session ?? null,
        get(quarkWaitingAtom(id)),
        // This page's device there: what this page's own computer asked of it is "this computer"'s.
        matter.devices.here,
      ),
    )
    .sort((a, b) => a.askedAt - b.askedAt),
);

/**
 * What waits on each computer, by ID, once everything that tells of it has
 * answered (its requests, its agents' asks, its quarks' agents): a computer
 * not answered yet, or no longer held, isn't listed, so what waited before
 * the page heard it, or before it came back, reads as there already
 * (`useAskTouch`).
 */
export const heardWaitingAtom = Atom.readable(
  (get): readonly { readonly computer: string; readonly ids: readonly string[] }[] => {
    const waiting = get(waitingAtom);
    return get(connectionsAtom).all.flatMap(({ computer: { id } }) =>
      AsyncResult.isInitial(get(confirmationsFactAtom(id))) ||
      AsyncResult.isInitial(get(quarkWaitingFactAtom(id))) ||
      !get(agentReportedAtom(id))
        ? []
        : [
            {
              computer: id,
              ids: waiting.flatMap((item) => (item.computer === id ? [item.id] : [])),
            },
          ],
    );
  },
);
