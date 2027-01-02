import * as Atom from "effect/reactivity/Atom";
import { connectionOf } from "../connections.ts";
import { matterOpensOn } from "../matter-conversation.ts";
import type { SettingsTarget } from "../SettingsView.tsx";
import { personOpenedAtom, windowAreaAtom } from "../use-window-area.ts";
import { opened, shownOn } from "../window-area.ts";
import { addedAtom } from "./computers.ts";
import { connectionsAtom } from "./registry.tsx";
import { leaveSettingsAtom } from "./unsaved.ts";

interface Shown {
  readonly target: SettingsTarget;
  /** How many settings, commands, rows and quarks' tabs were picked: each
   * pick is new, so picking the same one again lights or shows it again. */
  readonly picks: number;
}
// Settings opens on You, the sidebar's first page.
const shownAtom = Atom.keepAlive(Atom.make<Shown>({ target: { page: "you" }, picks: 0 }));

/** The page Settings is at; written to take it to another, which waits
 * while a page is held (`settingsHeldAtom`). */
export const settingsTargetAtom = Atom.writable(
  (get) => get(shownAtom).target,
  (ctx, next: SettingsTarget) => {
    const leave = (at: Atom.WriteContext<unknown>) => {
      const { picks } = at.get(shownAtom);
      const picked =
        ("setting" in next && next.setting) ||
        ("command" in next && next.command) ||
        ("row" in next && next.row) ||
        ("quark" in next && next.tab);
      at.set(
        shownAtom,
        picked ? { target: { ...next, at: picks + 1 }, picks: picks + 1 } : { target: next, picks },
      );
    };
    ctx.set(leaveSettingsAtom, { part: "page", leave });
  },
);

const chosenAtom = Atom.keepAlive(Atom.make<string | null>(null));

/** The computer chosen for Settings' pages of a computer, by its ID: by the
 * person at its top, as Settings opened over its connected window, or the
 * one Settings fell to and kept (`SettingsWindow`). Another waits while a
 * page is held (`settingsHeldAtom`); the one it is at leaves nothing. */
export const settingsChosenAtom = Atom.writable(
  (get) => get(chosenAtom),
  (ctx, next: string | null) =>
    ctx.set(leaveSettingsAtom, {
      part: "computer",
      leave: next === ctx.get(chosenAtom) ? undefined : (at) => at.set(chosenAtom, next),
    }),
);

/**
 * The computer Settings draws its pages of a computer for, by its ID: the
 * one chosen, and still it while that computer is away, its pages then
 * saying so; another only when none was chosen, or the chosen one left the
 * device's roster: then the first the page holds (its own computer, where it
 * has one), none while none is connected. The device's pages (Appearance,
 * Chat, General's view, Computers) are drawn whatever it is.
 */
export const settingsComputerAtom = Atom.make((get): string | null => {
  const held = get(connectionsAtom);
  const chosen = get(settingsChosenAtom);
  const kept =
    chosen !== null &&
    (connectionOf(held, chosen) !== undefined || get(addedAtom).some(({ id }) => id === chosen));
  return kept ? chosen : (held.all[0]?.computer.id ?? null);
});

/**
 * Where one of Matter's two acts (opening Settings, opening its
 * conversation) is asked to open: on the computer of the thing its caller
 * holds (a quark, a failure, a schedule, a request), or, for a caller that
 * holds none (the mark's own buttons, search's pages), on the one shown now.
 * Each act takes it, so no caller with a thing can leave its computer out.
 */
export type OpensOn = { readonly computer: string } | typeof SHOWN_NOW;
/** For a caller that holds nothing of a computer: the one shown now. */
export const SHOWN_NOW = "shown now";

/** Written to open Settings' window, from anywhere in the shell, at
 * `target`, else at the page it was at (in the hand, on its list). At the computer it is asked on,
 * away or not (its pages then say where it stands); asked with nothing of a
 * computer in hand, at the computer of the window in front, when that window
 * is one connected computer's, while an away window's leaves the last
 * choice as it is. The person's opening, so it takes the focus, but where a
 * setting's row or a quark's, which takes the focus itself as it draws, is
 * the target. */
export const openSettingsAtom = Atom.writable(
  (get) => get(settingsTargetAtom),
  (ctx, { target, on }: { readonly target?: SettingsTarget; readonly on: OpensOn }) => {
    const area = ctx.get(windowAreaAtom);
    if (on !== SHOWN_NOW) ctx.set(settingsChosenAtom, on.computer);
    else {
      const front = area.active ? area.computers[area.active] : undefined;
      if (front && connectionOf(ctx.get(connectionsAtom), front))
        ctx.set(settingsChosenAtom, front);
    }
    if (target) ctx.set(settingsTargetAtom, target);
    // Opened again, it no longer waits to close.
    ctx.set(leaveSettingsAtom, { part: "window", leave: undefined });
    ctx.set(windowAreaAtom, opened(area, "settings", target ? "item" : "list"));
    if (!(target && (("setting" in target && target.setting) || ("row" in target && target.row))))
      ctx.set(personOpenedAtom, "settings");
  },
);

/** The computer Matter's conversation opens on, asked `on`: its own, or for
 * one shown now, the page's own while closed, else the one it already shows
 * (`matterOpensOn`); none while the page holds none. */
export function conversationOn(
  page: { get<A>(atom: Atom.Atom<A>): A },
  on: OpensOn,
): string | undefined {
  if (on !== SHOWN_NOW) return on.computer;
  return matterOpensOn(page.get(windowAreaAtom), page.get(connectionsAtom));
}

/** How many times Matter's conversation was opened: its message box takes
 * the focus each time. Written to open its window on the computer asked
 * (`conversationOn`), away or not (it then says where that computer stands). */
export const conversationOpensAtom = Atom.keepAlive(
  Atom.writable(
    () => 0,
    (ctx, on: OpensOn) => {
      const area = ctx.get(windowAreaAtom);
      const computer = conversationOn(ctx, on);
      ctx.set(
        windowAreaAtom,
        opened(
          computer === undefined ? area : shownOn(area, "conversation", computer),
          "conversation",
        ),
      );
      ctx.setSelf(ctx.get(conversationOpensAtom) + 1);
    },
  ),
);
