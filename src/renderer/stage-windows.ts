import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { isMatterWindow, MATTER_WINDOWS, type MatterWindow } from "../sdk/windows.ts";
import type { PlacedQuark } from "./connections.ts";
import { type Connections, connectionOf, isKept } from "./connections.ts";
import { QUARKS_GLYPH_URL } from "./nav-icon.tsx";
import { type Runtime, showing } from "./quark-runtime.tsx";
import { addedAtom } from "./shell/computers.ts";
import { settingsComputerAtom } from "./shell/settings.ts";
import type { useComputerParts } from "./use-computer-parts.tsx";
import type { useWindowArea } from "./use-window-area.ts";
import type { WindowId } from "./window-area.ts";
import { titleText, type WindowTitle, windowTitle } from "./window-places.ts";

/** The size each of Matter's own windows opens at. */
const MATTER_WINDOW_SIZES: Record<MatterWindow, readonly [number, number]> = {
  settings: [880, 680],
  conversation: [520, 680],
  marketplace: [920, 680],
};

/**
 * Each window as the stage names it, sizes it and tells agents of it: its
 * title in parts and in words, the size it opens at, the computer it shows
 * and the one its title names, the quark whose overview its ? opens, and
 * what `matter_windows` says of it (`describe`).
 */
export function stageWindows({
  registry,
  held,
  windows: { area, windowed, owner, nameOf, locationOf },
  runtimes,
  everyQuark,
  isElsewhere,
  matterShown,
}: {
  registry: AtomRegistry.AtomRegistry;
  held: Connections;
  windows: ReturnType<typeof useWindowArea>;
  runtimes: Readonly<Record<string, Runtime>>;
  everyQuark: readonly PlacedQuark[];
  /** Whether the person isn't at `computer` (`isElsewhereAtom`). */
  isElsewhere(computer: string): boolean;
  matterShown: ReturnType<typeof useComputerParts>["matterShown"];
}) {
  const here = held.here;
  const dimensions = (id: WindowId): [number, number] => {
    if (isMatterWindow(id)) return [...MATTER_WINDOW_SIZES[id]];
    const quark = owner(id);
    return [quark?.manifest.window?.width ?? 800, quark?.manifest.window?.height ?? 600];
  };
  /** A window's title in its parts: its quark, and the place the quark
   * named it after while it shows that place. */
  const titleParts = (id: WindowId): WindowTitle => {
    if (isMatterWindow(id)) {
      // Matter's conversation names its computer while there are several.
      const computer = computerNamed(id);
      return {
        quark: MATTER_WINDOWS[id],
        icon: { kind: "matter", window: id },
        ...(computer ? { computer } : {}),
      };
    }
    const quark = owner(id);
    const named = nameOf(id, quark ? runtimes[quark.installation]?.ui : undefined);
    const own = quark?.manifest.title ?? awayTitle(id);
    const number = area.quarks[id]?.number ?? 1;
    const icon = { kind: "quark", url: quark?.iconUrl ?? QUARKS_GLYPH_URL } as const;
    // A named window is told apart by its place; an unnamed one by its
    // number; one whose quark runs on several computers by its computer too.
    const computer = computerNamed(id);
    return {
      ...(named ? windowTitle(own, named) : { quark: number > 1 ? `${own} ${number}` : own }),
      icon,
      ...(computer ? { computer } : {}),
    };
  };
  /** A window whose computer isn't connected is named as its quark is on
   * any computer the page reaches. */
  const awayTitle = (id: WindowId) => {
    const quarkId = area.quarks[id]?.quarkId;
    return everyQuark.find((quark) => quark.manifest.id === quarkId)?.manifest.title ?? "Quark";
  };
  const title = (id: WindowId) => titleText(titleParts(id));
  /** A window's quark whose overview its ? opens: this computer's only, as
   * Settings shows this computer's quarks. */
  const ownQuarkOf = (id: WindowId) => {
    const quark = isMatterWindow(id) ? undefined : owner(id);
    return quark && quark.computer === here?.computer.id ? quark.manifest.id : undefined;
  };
  /** A computer as a title names it: as its connection says it, else the roster. */
  const asNamed = (computer: string): NonNullable<WindowTitle["computer"]> => {
    const { name, icon } = connectionOf(held, computer)?.computer ??
      registry.get(addedAtom).find((each) => each.id === computer) ?? { name: "that computer" };
    return { name, ...(icon ? { icon } : {}) };
  };
  /** The computers Matter's conversation can show (connected and non-off
   * roster peers, plus the currently shown computer if away), while there is
   * another to choose. */
  const conversationComputers = () => {
    if (matterShown.kind === "nowhere") return undefined;
    const on =
      matterShown.kind === "on" ? matterShown.connection.computer.id : matterShown.computer;
    const running = held.all.map((connection) => connection.computer);
    const offline = registry
      .get(addedAtom)
      .filter((computer) => !computer.off && !running.some((each) => each.id === computer.id))
      .map(({ id, name, icon }) => ({ id, name, ...(icon ? { icon } : {}) }));
    // How the person leaves it once its computer went away or left the roster.
    const away =
      running.some((computer) => computer.id === on) ||
      offline.some((computer) => computer.id === on)
        ? []
        : [{ id: on, name: asNamed(on).name }];
    const choices = [...away, ...running, ...offline];
    return choices.some((computer) => computer.id !== on)
      ? { on, here: here?.computer.id, choices }
      : undefined;
  };
  /** The computer a window's title names: the one it shows, where the person
   * isn't at it (`isElsewhereAtom`) or another connected one has its quark
   * (by its ID, at any version); Matter's conversation's while there are
   * several. */
  const computerNamed = (id: WindowId): WindowTitle["computer"] => {
    if (id === "conversation") {
      const on = conversationComputers()?.on;
      return on === undefined ? undefined : asNamed(on);
    }
    const quarkId = area.quarks[id]?.quarkId;
    const on = area.computers[id];
    if (quarkId === undefined || on === undefined) return undefined;
    const alsoElsewhere = windowed.quarks.some(
      (quark) =>
        quark.manifest.id === quarkId &&
        quark.computer !== on &&
        connectionOf(held, quark.computer) !== undefined,
    );
    return isElsewhere(on) || alsoElsewhere ? asNamed(on) : undefined;
  };
  /** The computer a window shows: Matter's conversation's, a quark's
   * window's, the app's own for Settings and the Marketplace. */
  const computerOfWindow = (id: WindowId): string | undefined =>
    id === "conversation"
      ? matterShown.kind === "on"
        ? matterShown.connection.computer.id
        : undefined
      : isMatterWindow(id)
        ? here?.computer.id
        : area.computers[id];
  const describe = (id: WindowId) => {
    const location = locationOf(id);
    const quark = isMatterWindow(id) ? undefined : owner(id);
    // A kept quark's window shows that its computer connects, nothing of the quark.
    const shown =
      quark && !isKept(quark)
        ? showing(quark, runtimes[quark.installation], { mode: "view", window: id })
        : undefined;
    // Another computer's window says which, by name, connected or not:
    // its things live there. Settings is at the computer it draws.
    const on =
      id === "conversation"
        ? matterShown.kind === "on"
          ? matterShown.connection.computer.id
          : matterShown.kind === "away"
            ? matterShown.computer
            : undefined
        : id === "settings"
          ? (registry.get(settingsComputerAtom) ?? undefined)
          : isMatterWindow(id)
            ? undefined
            : area.computers[id];
    const elsewhere =
      on !== undefined && on !== here?.computer.id
        ? (connectionOf(held, on)?.computer.name ??
          registry.get(addedAtom).find((each) => each.id === on)?.name)
        : undefined;
    return {
      quark: quark?.manifest.id ?? null,
      title: title(id),
      view: location?.view ?? null,
      params: location?.params ?? null,
      ...(elsewhere !== undefined ? { computer: elsewhere } : {}),
      // Agents read what the window's code threw beside what the person reads.
      ...(shown?.kind === "unavailable"
        ? {
            unavailable: `${shown.reason ?? shown.heading}${shown.detail ? ` (${shown.detail})` : ""}`,
          }
        : {}),
    };
  };
  return {
    dimensions,
    titleParts,
    title,
    ownQuarkOf,
    conversationComputers,
    computerOfWindow,
    describe,
  };
}
