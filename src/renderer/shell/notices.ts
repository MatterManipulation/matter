import * as Atom from "effect/reactivity/Atom";
import type { UnseenNotification } from "../../sdk/notifications.ts";
import {
  type ActiveConversation,
  activeConversations,
  atWork,
  byGroup,
} from "../conversation-activity.ts";
import { type UnwatchedInstalls, unwatchedInstalls } from "../InstallCard.tsx";
import { agentAnsweredAtom, agentViewOfAtom } from "./agent.ts";
import {
  confirmationsAtom,
  dismissedInstallsAtom,
  notificationCardAtom,
  notificationsAtom,
  quarkActivityAnsweredAtom,
  quarkActivityAtom,
  quarkChangesAtom,
} from "./facts.ts";
import { quarksOfAtom } from "./matter-state.ts";
import { connectionsAtom } from "./registry.tsx";

/** Something one computer's Matter said, with that computer. */
export type On<T> = T & { readonly computer: string };

/** What every computer the page holds told the person that they haven't seen, oldest first. */
export const unseenAtom = Atom.readable((get): readonly On<UnseenNotification>[] =>
  get(connectionsAtom)
    .all.flatMap(({ computer: { id } }) =>
      get(notificationsAtom(id)).unseen.map((unseen) => ({ ...unseen, computer: id })),
    )
    .sort((a, b) => a.at - b.at),
);

/** The notification card each computer's Matter said to show, newest last. */
const cardsOf = (get: <A>(atom: Atom.Atom<A>) => A) =>
  get(connectionsAtom)
    .all.flatMap(({ computer: { id } }): On<UnseenNotification>[] => {
      const card = get(notificationCardAtom(id));
      return card ? [{ ...card, computer: id }] : [];
    })
    .sort((a, b) => a.at - b.at);

/** The notification on the card under the mark: the newest any computer's
 * Matter said to show while Matter is in front, until it is seen. Written
 * with null to put that card away, on its own computer alone: another's
 * waits its turn. */
export const noticeCardAtom = Atom.writable(
  (get): On<UnseenNotification> | null => cardsOf(get).at(-1) ?? null,
  (ctx, put: null) => {
    const shown = cardsOf((atom) => ctx.get(atom)).at(-1);
    if (shown) ctx.set(notificationCardAtom(shown.computer), put);
  },
);

/** The installs no window shows on every computer the page holds, as one
 * card (`UnwatchedInstalls`), each row named by its computer while there are
 * several, and the computer of each build and failure by its ID, which its
 * Cancel and Dismiss reach. */
export const installsAtom = Atom.readable((get) => {
  const { all, here } = get(connectionsAtom);
  const dismissed = get(dismissedInstallsAtom).ids;
  const computerOf = new Map<string, string>();
  const each = all.flatMap((connection): UnwatchedInstalls[] => {
    const { id, name } = connection.computer;
    const rebuilding = get(quarksOfAtom(id))
      .filter((quark) => quark.rebuild && !quark.rebuild.failed)
      .map((quark) => quark.manifest.id);
    const installs = unwatchedInstalls(get(quarkChangesAtom(id)), rebuilding, dismissed);
    if (!installs) return [];
    const named = <T extends { readonly id: string; readonly title: string }>(row: T): T => {
      computerOf.set(row.id, id);
      return all.length > 1 ? { ...row, title: `${row.title} · ${name}` } : row;
    };
    return [
      {
        ...installs,
        building: installs.building.map(named),
        failed: installs.failed.map(named),
        // An update is reviewed in Settings, the app's own computer's alone.
        updatable: connection === here ? installs.updatable : [],
      },
    ];
  });
  const installs = each.reduce<UnwatchedInstalls | undefined>(
    (all, next) =>
      all
        ? {
            pass: all.pass || next.pass,
            tools: all.tools || next.tools,
            building: [...all.building, ...next.building],
            waiting: all.waiting + next.waiting,
            failed: [...all.failed, ...next.failed],
            updatable: [...all.updatable, ...next.updatable],
          }
        : next,
    undefined,
  );
  return { installs, computerOf };
});

/** The conversations that work or wait on the person on every computer the
 * page holds, each with its computer, in the menu's order (`byGroup`). Work
 * is what a computer answers now: one away, or back and not yet answered
 * over its new connection, keeps what waits on the person and what failed,
 * as it last said them, and nothing it said was at work. */
export const activeAtom = Atom.readable((get): readonly On<ActiveConversation>[] =>
  get(connectionsAtom)
    .all.flatMap(({ computer: { id }, state }) =>
      activeConversations(
        get(agentViewOfAtom(id))?.session ?? null,
        get(quarkActivityAtom(id)),
        get(confirmationsAtom(id)),
        get(agentViewOfAtom(id))?.linked,
      )
        // Each feed's work only once it answered over this connection: a
        // quark's from its activity, the rest from Matter's view.
        .filter(
          (conversation) =>
            !atWork(conversation.state) ||
            (state.kind === "live" &&
              get(
                conversation.owner.kind === "quark"
                  ? quarkActivityAnsweredAtom(id)
                  : agentAnsweredAtom(id),
              )),
        )
        .map((conversation) => ({ ...conversation, computer: id })),
    )
    .sort(byGroup),
);

/** Whether any agent works now, or waits on work it started, on any computer
 * that answers: the mark works with it. */
export const workingAtom = Atom.readable((get) =>
  get(activeAtom).some(({ state }) => atWork(state)),
);
