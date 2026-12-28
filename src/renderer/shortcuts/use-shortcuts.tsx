import { useAtomValue } from "@effect/atom-react/Hooks";
import type { CommandKeys } from "@matter/ui/host";
import { findOwner, runFind } from "@matter/ui/host";
import { createContext, useContext, useEffect, useEffectEvent, useMemo, useState } from "react";
import { toast } from "sonner";
import type { QuarkDescriptor } from "../../sdk/contracts.ts";
import {
  type ShortcutBinding,
  type ViewPreferences,
  withPreference,
} from "../../sdk/preferences.ts";
import type { Chord, PagePress } from "../../sdk/shortcuts.ts";
import {
  PAGE_SHORTCUTS_LIMIT,
  sameChord,
  shortcutAria,
  shortcutLabel,
  shortcutText,
} from "../../sdk/shortcuts.ts";
import type { PaletteTarget } from "../palette/entries.ts";
import { keepViewPreferencesAtom, viewPreferencesAtom } from "../shell/preferences.ts";
import { useRequest } from "../shell/use-request.ts";
import type { WindowArea } from "../window-area.ts";
import { heldByDialog, listenForShortcuts, windowCommands } from "./listener.ts";
import {
  bindAll,
  type Command,
  type MatterCommand,
  matterCommands,
  quarkCommands,
  rebound,
  resolve,
  takenFrom,
} from "./registry.ts";

export const ShortcutsContext = createContext<ReturnType<typeof useShortcuts> | null>(null);
export const useShortcutRegistry = () => useContext(ShortcutsContext);
/** How a window registers the commands its view answers: the same function
 * for the page's life, so a window's frame isn't drawn again as bindings change. */
export const CommandRegisterContext = createContext<
  ReturnType<typeof windowCommands>["register"] | null
>(null);

export function useShortcuts({
  quarks,
  area,
  mac,
  shows,
  compact,
  matter,
  perform,
  elsewhere,
}: {
  quarks: readonly QuarkDescriptor[];
  area: WindowArea;
  mac: boolean;
  /** The workspace shows: while the first open has the screen, no command
   * answers its keys or the search box, since what they open shows to no one. */
  shows: boolean;
  /** One window under one row (`isCompact`): it has no tray, so putting
   * windows away is offered neither by its keys nor by the search box. */
  compact: boolean;
  matter: { palette(): void; settings(): void; away(): void };
  perform(target: PaletteTarget, title: string): void;
  /** The computer of the window in front, when it isn't this app's own:
   * a quark's key pressed there is its quark's on that computer. */
  elsewhere?: { readonly computer: string; readonly name: string } | undefined;
}) {
  const preferences = useAtomValue(viewPreferencesAtom);
  const keep = useRequest(keepViewPreferencesAtom);
  const [, redraw] = useState(0);
  const leases = useMemo(() => windowCommands(() => redraw((n) => n + 1)), []);
  const commands = [
    ...matterCommands(),
    ...quarks.flatMap((q) =>
      quarkCommands(
        {
          kind: "quark",
          quark: q.manifest.id,
          installation: q.installation,
          title: q.manifest.title,
        },
        q.manifest.commands ?? [],
      ),
    ),
  ];
  const chosen = preferences?.shortcuts ?? [];
  /** Keeps `set` as every binding the person chose, over `over`: the
   * preferences now, unless the caller is keeping newer ones. */
  const keepBindings = (
    set: readonly ShortcutBinding[],
    over: ViewPreferences | undefined = preferences,
  ) => {
    if (over) void keep(withPreference(over, "shortcuts", set));
  };
  const bound = bindAll(commands, chosen);
  const front = area.active;
  const owner = front ? area.quarks[front]?.quarkId : undefined;
  const running = new Set(
    quarks.filter((q) => q.enabled && q.status === "ready").map((q) => q.installation),
  );
  const candidates = bound.filter(
    ({ command }) =>
      shows &&
      (command.owner.kind === "matter"
        ? !(compact && command.key === "away")
        : running.has(command.owner.installation) &&
          (command.action.kind !== "window" ||
            (command.owner.quark === owner && front && leases.get(front, command.key)))),
  );
  // The palette offers every running quark's actions; keys stay with the quark in front.
  const keyCandidates = candidates.filter(
    ({ command }) => command.owner.kind === "matter" || command.owner.quark === owner,
  );
  const run = (command: Command, target: EventTarget | null = document.activeElement) => {
    // Recheck availability for a palette row that was drawn before a run stopped.
    if (!candidates.some((b) => b.command.id === command.id)) return;
    const action = command.action;
    // The front window's quark on another computer: its own there.
    const there =
      command.owner.kind === "quark" && command.owner.quark === owner ? elsewhere : undefined;
    if (command.owner.kind === "matter") {
      if (command.key === "find") {
        const owner = findOwner(target);
        if (owner) runFind(owner);
      } else if (command.key === "palette" || command.key === "settings" || command.key === "away")
        matter[command.key]();
    } else if (action.kind === "window") {
      if (front) leases.get(front, command.key)?.();
    } else if (action.kind === "open")
      perform(
        {
          kind: "place",
          quark: command.owner.quark,
          view: action.view,
          params: action.params,
          ...(there ? { computer: there.computer } : {}),
        },
        command.title,
      );
    // A command of another computer's quark runs there, from its own Matter.
    else if (action.kind === "run" && there) toast(`This is done in Matter on ${there.name}.`);
    else if (action.kind === "run")
      perform(
        {
          kind: "commandRun",
          quark: command.owner.quark,
          service: action.service,
          member: action.member,
        },
        command.title,
      );
  };
  // Matter's commands with the keys that run them where the person is: none
  // the quark in front has taken. Its menu names these.
  const matterKeys = bound
    .filter(({ command }) => command.owner.kind === "matter")
    .map((matter) => {
      const taken = takenFrom(matter, keyCandidates, mac);
      return taken.length === 0
        ? matter
        : {
            ...matter,
            chords: matter.chords.filter(
              (chord) => !taken.some((each) => sameChord(each.chord, chord, mac)),
            ),
          };
    });
  // What the search box lists: Find only while a conversation is in the window
  // in front, which `search` finds it in.
  const searched = candidates.filter(
    ({ command }) =>
      command.searched === "always" ||
      (command.searched === "inConversation" && findOwner(null) !== undefined),
  );
  const readNow = useEffectEvent(() => ({ candidates: keyCandidates, mac }));
  const runNow = useEffectEvent(run);
  useEffect(() => listenForShortcuts(readNow, runNow), []);
  // What works from inside a quark's web page, whose keys main hears first:
  // what works while typing, but Find, which in a page is the page's own.
  const pageCandidates = keyCandidates.filter(
    ({ command }) =>
      command.inFields && !(command.owner.kind === "matter" && command.key === "find"),
  );
  return {
    bound,
    candidates,
    searched,
    matterKeys,
    mac,
    run,
    /** Runs a command the search box picked: on the window in front, not on
     * the box's own field, which has the focus as it closes. */
    search: (command: Command) => run(command, null),
    /** The keys main takes from every such page, as Matter writes them. */
    pageKeys: pageCandidates
      .flatMap(({ chords }) => chords.map(shortcutText))
      .slice(0, PAGE_SHORTCUTS_LIMIT),
    /** One of them, pressed in the page showing at `slot`. */
    fromPage: (press: PagePress, slot: HTMLElement) => {
      // The command key alone is main's word for it tapped twice in the page:
      // the mark's bar, as its keys open it, where no other dialog holds them.
      if (press.key === (mac ? "Meta" : "Control")) {
        const bar = pageCandidates.find(
          ({ command }) => command.owner.kind === "matter" && command.key === "palette",
        );
        if (bar && !heldByDialog(slot, { bar: true })) run(bar.command, slot);
        return;
      }
      if (heldByDialog(slot)) return;
      const command = resolve(press, pageCandidates, { inField: true, inShell: false }, mac);
      if (command) run(command, slot);
    },
    register: leases.register,
    /** The keys of each window command of `quark`, as the person reads
     * them: its first chord, the person's own or its default. */
    keysOf: (quark: string): Readonly<Record<string, CommandKeys>> =>
      Object.fromEntries(
        bound.flatMap(({ command, chords }) =>
          command.owner.kind === "quark" &&
          command.owner.quark === quark &&
          command.action.kind === "window" &&
          chords[0]
            ? [
                [
                  command.key,
                  { label: shortcutLabel(chords[0], mac), keys: shortcutAria(chords[0], mac) },
                ],
              ]
            : [],
        ),
      ),
    label: (key: MatterCommand) =>
      matterKeys
        .find((b) => b.command.id === `matter:${key}`)
        ?.chords.map((c) => shortcutLabel(c, mac))
        .join(" / ") ?? "",
    /** The person's bindings, as preferences keep them. */
    chosen,
    rebind: (command: Command, keys: readonly Chord[]) =>
      keepBindings(rebound(chosen, command, keys, shortcutText, mac)),
    keepBindings,
  };
}
