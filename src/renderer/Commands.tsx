import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useEffect, useEffectEvent, useMemo } from "react";
import { toast } from "sonner";
import type { DesktopBridge } from "../sdk/desktop.ts";
import { PAGES_PARTITION } from "../sdk/pages.ts";
import type { Device } from "./bridges.ts";
import { commandKey } from "./command-key.ts";
import {
  type Connections,
  connectionOf,
  type PlacedQuark,
  type PlacedState,
} from "./connections.ts";
import {
  appearanceAfter,
  type PaletteAction,
  type PaletteEntry,
  type PaletteTarget,
} from "./palette/entries.ts";
import { everyPaletteAtom } from "./palette/published.ts";
import { usePaletteUses } from "./palette/uses.ts";
import { themeCatalogueAtom } from "./shell/appearance.ts";
import { settled } from "./shell/main.ts";
import { searchPickAtom } from "./shell/search-picks.ts";
import { SHOWN_NOW } from "./shell/settings.ts";
import { useRequest } from "./shell/use-request.ts";
import { useShortcuts } from "./shortcuts/use-shortcuts.tsx";
import type { useLook } from "./use-look.ts";
import type { useConversationOpens } from "./use-matter-conversation.ts";
import type { usePersonOpens } from "./use-person-opens.ts";
import type { useWindowArea } from "./use-window-area.ts";
import { awayToggled, rearranged, shownIn } from "./window-area.ts";
import { planReusing } from "./window-requests.ts";

type WindowArea = ReturnType<typeof useWindowArea>;

/** Whether the focus is where the person isn't working: nowhere, on the mark
 * or on a tray chip. */
const focusIsFree = () =>
  document.activeElement?.matches("body, .nucleus-mark, [data-window-chip]") ?? true;

/**
 * Matter's commands as the person gives them: its shortcuts (`useShortcuts`),
 * those pressed in a web page an agent showed, Away, the palette and what
 * it remembers being picked, and the command key that also opens the mark's
 * menu. What a palette row does is `paletteActs`, made once the page draws.
 */
export function useCommands({
  registry,
  device,
  own,
  held,
  ownId,
  quarks,
  windows: { area, change: changeArea, windowed },
  workspaceShows,
  compact,
  opens: { openSettings, focusFront },
  onBar,
  closeBar,
  perform,
}: {
  registry: AtomRegistry.AtomRegistry;
  device: Device;
  /** The page's own computer's bridge, if it has one. */
  own: DesktopBridge | undefined;
  held: Connections;
  ownId: string;
  /** The page's own computer's quarks, as its state said them. */
  quarks: readonly PlacedQuark[];
  windows: WindowArea;
  /** Whether the first open is over and the windows show. */
  workspaceShows: boolean;
  compact: boolean;
  opens: ReturnType<typeof usePersonOpens>;
  /** The palette command: opens the mark's bar, and closes it again. */
  onBar(): void;
  /** Puts the mark's bar away, if it is open. */
  closeBar(): void;
  /** What a palette row does (`paletteActs`). */
  perform(target: PaletteTarget, title: string): void;
}) {
  const here = held.here;
  const pickRuns = useRequest(searchPickAtom(ownId));
  // Away sends every window shown to the tray; with none shown, the ones it
  // sent come back as they were, and those the person minimized stay. It acts
  // on the area as it is when pressed, never on one drawn before. With none
  // to send or bring back it does nothing, and the bar stays as it is.
  const toggleAway = () => {
    let changed = false;
    changeArea((current) => {
      const next = awayToggled(current, shownIn(current, windowed));
      changed = next !== current;
      return next;
    });
    if (!changed) return;
    // The bar never stays over the windows that come back; with none shown,
    // the empty stage opens it again.
    closeBar();
    // The bar gives the focus back to what had it; where that is no place to
    // work in, the window in front takes it.
    requestAnimationFrame(() => {
      if (focusIsFree()) focusFront();
    });
  };
  // The platform modifier also opens the mark's menu when tapped twice.
  const command = useMemo(() => commandKey(device.platform), [device.platform]);
  const paletteUses = usePaletteUses();
  // Every computer's index is heard for the page's life, ready as the palette opens.
  useEffect(() => registry.mount(everyPaletteAtom), [registry]);
  // The window in front, when it shows another computer's quark: its keys act there.
  const frontComputer = area.active ? area.computers[area.active] : undefined;
  const frontConnection =
    frontComputer && frontComputer !== here?.computer.id
      ? connectionOf(held, frontComputer)
      : undefined;
  const elsewhereFront = frontConnection && {
    computer: frontConnection.computer.id,
    name: frontConnection.computer.name,
  };
  const shortcuts = useShortcuts({
    quarks,
    area,
    mac: device.platform === "darwin",
    shows: workspaceShows,
    compact,
    matter: {
      palette: onBar,
      settings: () => {
        closeBar();
        openSettings();
      },
      away: toggleAway,
    },
    perform,
    elsewhere: elsewhereFront,
  });
  // One of Matter's shortcuts pressed in a page an agent showed, which main
  // heard first: it runs where that page's frame is, as in a quark's page.
  const pageShortcut = useEffectEvent(shortcuts.fromPage);
  useEffect(
    () =>
      own?.web.onShortcut((url, press) => {
        const frame = [...document.querySelectorAll<HTMLElement>("webview")].find(
          (each) =>
            each.getAttribute("partition") === PAGES_PARTITION && each.getAttribute("src") === url,
        );
        if (frame) pageShortcut(press, frame);
      }),
    [own],
  );
  return { pickRuns, command, paletteUses, shortcuts };
}

type Commands = ReturnType<typeof useCommands>;

/** What a palette row does and what the search box searches, as this draw has it. */
export function paletteActs({
  commands: { pickRuns, paletteUses, shortcuts },
  registry,
  frameState,
  everyQuark,
  compact,
  look: { backgrounds, appearance, changeAppearance },
  windows: { change: changeArea, openQuarkWindow },
  opens: { openedForPerson, showSettings, focusFront, openForPerson },
  conversation: { openConversation },
}: {
  commands: Commands;
  registry: AtomRegistry.AtomRegistry;
  /** Matter's state as the frame draws it. */
  frameState: PlacedState;
  everyQuark: readonly PlacedQuark[];
  compact: boolean;
  look: ReturnType<typeof useLook>;
  windows: WindowArea;
  opens: ReturnType<typeof usePersonOpens>;
  conversation: ReturnType<typeof useConversationOpens>;
}) {
  /** What a palette row does, on the window area as it is when it runs;
   * `label` names it to the person. */
  /** `fromBar`: run from the mark's bar, which gives the focus back where it
   * was when what runs opens nothing (`WorkspaceMark`). */
  const perform = (target: PaletteTarget, label: string, fromBar = false) => {
    switch (target.kind) {
      case "command":
        return shortcuts.search(target.command);
      case "commandRun": {
        // Run in the run the person sees: one that started meanwhile refuses it.
        const quark = frameState.quarks.find((each) => each.manifest.id === target.quark);
        if (quark?.status !== "ready" || quark.run === "none") {
          toast.error(`${quark?.manifest.title ?? "Its quark"} isn't running.`);
          return;
        }
        void pickRuns(
          {
            kind: "command",
            quark: target.quark,
            call: { service: target.service, member: target.member, run: quark.run },
          },
          label,
        );
        return;
      }
      case "quark":
      case "place": {
        // A place takes the quark's window the person is in, or was in last,
        // rather than opening another, as a notification does.
        const result = openQuarkWindow(
          {
            action: "open",
            quark: target.quark,
            ...(target.kind === "place" ? { view: target.view, params: target.params } : {}),
            ...(target.computer ? { computer: target.computer } : {}),
          },
          target.kind === "place" ? planReusing : undefined,
        );
        openedForPerson(result);
        if (!result.ok) toast.error(result.failure.message);
        return;
      }
      case "operation": {
        // It shows at once that it runs, then that it's done or why not, on its computer.
        void settled(
          registry.get(searchPickAtom(target.computer))(
            { kind: "operation", run: target.run },
            label,
          ),
        );
        return;
      }
      case "settings":
        return showSettings({ target: target.target, on: target.on });
      case "theme":
      case "background":
        return changeAppearance(
          appearanceAfter(appearance, target, registry.get(themeCatalogueAtom).themes),
        );
      case "layout":
        changeArea((current) => rearranged(current, target.layout));
        if (!fromBar) return focusFront();
        // From the bar the focus goes back where it was, unless the window
        // that had it is out of sight now: then the one in front takes it.
        requestAnimationFrame(() => {
          if (document.activeElement === document.body) focusFront();
        });
        return;
      case "conversation":
        return openConversation(SHOWN_NOW);
      case "marketplace":
        return openForPerson("marketplace");
    }
  };
  /** What the search box searches, in the palette and in home's dock. */
  const searchBox = {
    quarks: frameState.quarks,
    commands: shortcuts.searched,
    mac: shortcuts.mac,
    compact,
    backgrounds: backgrounds.choices,
    uses: paletteUses.uses,
    iconOf: (quarkId: string) => everyQuark.find((quark) => quark.manifest.id === quarkId)?.iconUrl,
  };
  const runFound = (entry: PaletteEntry, action: PaletteAction, fromBar = false) => {
    paletteUses.pick(entry.id);
    // An entry's own action is the entry; another names what it does to it.
    perform(action.target, action.id ? `${action.title} “${entry.title}”` : entry.title, fromBar);
  };
  return { perform, searchBox, runFound };
}
