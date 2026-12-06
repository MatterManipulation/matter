import type { Computer } from "../../contract/computers.ts";
import type { Appearance, ThemeRecord, Themes } from "../../sdk/appearance.ts";
import type { BackgroundRef } from "../../sdk/backgrounds.ts";
import type { ComputerIcon } from "../../sdk/computer-icons.ts";
import type { QuarkDescriptor } from "../../sdk/contracts.ts";
import { withTheme } from "../../sdk/look-choices.ts";
import type { PaletteRun } from "../../sdk/palette.ts";
import type { BackgroundChoice } from "../backgrounds.tsx";
import type { SettingsTarget } from "../SettingsView.tsx";
import {
  pageLabel,
  pageShown,
  SETTINGS,
  SETTINGS_PAGES,
  settingShown,
} from "../settings/catalog.ts";
import { type OpensOn, SHOWN_NOW } from "../shell/settings.ts";
import { WINDOW_LAYOUTS, type WindowLayout } from "../window-layout.ts";

/** Where a row shows: its section, in the order `SECTIONS` gives. Recent is
 * where an entry used lately shows while nothing is typed. */
export type PaletteSection = "recent" | "actions" | "items" | "quarks" | "settings";

/** What a row does: a place Matter opens, or an operation a quark declared,
 * which runs through the same permission-checked dispatch as any other. */
export type PaletteTarget =
  | { kind: "command"; command: import("../shortcuts/registry.ts").Command }
  | { kind: "commandRun"; quark: string; service: string; member: string }
  /** `computer`'s copy of a quark, its window there. */
  | { kind: "quark"; quark: string; computer: string }
  /** `computer`, when a key pressed in another computer's window names its quark there. */
  | { kind: "place"; quark: string; view: string; params: unknown; computer?: string }
  /** An operation of `computer`'s quark, run there. */
  | { kind: "operation"; run: PaletteRun; computer: string }
  /** Settings at `target`, on the computer of the quark it is for, else on the one shown now. */
  | { kind: "settings"; target: SettingsTarget; on: OpensOn }
  | { kind: "layout"; layout: WindowLayout }
  /** Applies a theme or a background as Settings → Appearance does. */
  | { kind: "theme"; theme: string }
  | { kind: "background"; background: BackgroundRef | null }
  | { kind: "conversation" }
  | { kind: "marketplace" };

export interface PaletteAction {
  /** Unique among its entry's actions. */
  id: string;
  title: string;
  target: PaletteTarget;
}

/** One thing the palette finds: what it is called and is, where it lives in
 * Matter, and what it does, its first action Enter's. */
export interface PaletteEntry {
  /** Stable while the thing is the same, unique in the palette. */
  id: string;
  section: Exclude<PaletteSection, "recent">;
  title: string;
  /** What it is, as the person reads it: Session, Repository, Quark, Settings. */
  kind: string;
  /** What tells it apart from others of its title: a folder, a branch. */
  detail?: string;
  /** The computer `detail` names: its icon shows before it. */
  computerIcon?: ComputerIcon;
  /** The quark it belongs to, by name, for a quark's own item or action. */
  owner?: string;
  /** The quark whose icon it shows. */
  quark?: string;
  /** More words it is found by, never shown: a name or synonym, never a
   * sentence, which would match words the person can't see. */
  keywords?: readonly string[];
  /** Its quark is off or starting: shown dimmed, with why. */
  unavailable?: string;
  /** The keys that run it, as the person reads them (⌘,), for a command that has some. */
  shortcut?: string;
  actions: readonly [PaletteAction, ...PaletteAction[]];
}

/** A quark's name where its window shows it. */
export const quarkName = (quark: QuarkDescriptor) => quark.manifest.title;

/** Why a quark's rows are dimmed, from its status as the window has it,
 * or nothing while it runs. */
export function standing(quark: QuarkDescriptor): string | undefined {
  if (!quark.enabled) return "Off";
  switch (quark.status) {
    case "ready":
      return undefined;
    case "starting":
      return "Starting";
    case "stopping":
      return "Stopping";
    case "failed":
    case "unavailable":
      return "Couldn't start";
    case "disabled":
      return "Off";
  }
}

const one = (id: string, title: string, target: PaletteTarget) => [{ id, title, target }] as const;

/** One computer's quarks, as the page holds them. */
export interface QuarksOn {
  readonly computer: Computer;
  readonly quarks: readonly QuarkDescriptor[];
}

/**
 * Each connected computer's copy of each quark with a window, at any version,
 * off ones too, dimmed, opening their settings there to turn them on. A copy
 * names its computer where several have the quark, or where the person isn't
 * at that computer (`isElsewhere`).
 */
export function quarkEntries(
  everywhere: readonly QuarksOn[],
  isElsewhere: (computer: string) => boolean,
): PaletteEntry[] {
  const copies = everywhere.flatMap(({ computer, quarks }) =>
    quarks
      .filter((quark) => quark.manifest.window !== undefined)
      .map((quark) => ({ computer, quark })),
  );
  return copies.map(({ computer, quark }): PaletteEntry => {
    const { id } = quark.manifest;
    const named =
      isElsewhere(computer.id) ||
      copies.some((each) => each.quark.manifest.id === id && each.computer.id !== computer.id);
    const why = standing(quark);
    const settings: PaletteTarget = {
      kind: "settings",
      target: { quark: id },
      on: { computer: computer.id },
    };
    return {
      id: `quark:${computer.id}\n${id}`,
      section: "quarks",
      title: quarkName(quark),
      kind: "Quark",
      quark: id,
      keywords: [quark.manifest.title],
      ...(named ? { detail: computer.name, computerIcon: computer.icon } : {}),
      ...(why ? { unavailable: why } : {}),
      actions: quark.enabled
        ? [
            {
              id: "open",
              title: "Open",
              target: { kind: "quark", quark: id, computer: computer.id },
            },
            { id: "settings", title: "Open its settings", target: settings },
          ]
        : one("settings", "Turn it on in Settings", settings),
    };
  });
}

/**
 * What Matter itself offers: its conversation and Marketplace, how windows
 * sit (not in compact, which draws one window whatever the arrangement), and
 * Settings' pages and each added quark's: those shown where the page is
 * drawn (`pageShown`, `onTheComputer`). `quarks` are the page's own
 * computer's, their settings opened there (`on`).
 */
export function matterEntries(
  quarks: readonly QuarkDescriptor[],
  compact: boolean,
  onTheComputer: boolean,
  on: OpensOn,
  /** No keyboard is likely (`KEYLESS`): no setting only about keys. */
  keyless = false,
): PaletteEntry[] {
  return [
    {
      id: "matter:conversation",
      section: "actions",
      title: "Ask Matter",
      kind: "Action",
      keywords: ["conversation", "agent", "chat"],
      actions: one("open", "Open", { kind: "conversation" }),
    },
    {
      id: "matter:marketplace",
      section: "actions",
      title: "Find quarks in the Marketplace",
      kind: "Action",
      keywords: ["install", "add"],
      actions: one("open", "Open", { kind: "marketplace" }),
    },
    ...(compact ? [] : WINDOW_LAYOUTS).map(
      ({ value, label }): PaletteEntry => ({
        id: `matter:layout:${value}`,
        section: "actions",
        title: `Arrange windows: ${label}`,
        kind: "Layout",
        keywords: ["layout", "tile"],
        actions: one("arrange", "Arrange", { kind: "layout", layout: value }),
      }),
    ),
    ...SETTINGS_PAGES.filter(({ page }) => pageShown(page, onTheComputer)).map(
      ({ page, label, words }): PaletteEntry => ({
        id: `settings:${page}`,
        section: "settings",
        title: label,
        kind: "Settings",
        // In one list of matches, a page reads apart from what it is named for.
        detail: "Settings",
        keywords: words,
        actions: one("open", "Open", { kind: "settings", target: { page }, on: SHOWN_NOW }),
      }),
    ),
    // Each of Matter's settings, found by its name and the words it never
    // shows; the row’s effect line is for reading after opening it. One
    // named as its page is that page's row already.
    ...SETTINGS.filter(
      (setting) =>
        setting.name !== pageLabel(setting.page) && settingShown(setting, onTheComputer, keyless),
    ).map(
      (setting): PaletteEntry => ({
        id: `setting:${setting.id}`,
        section: "settings",
        title: setting.name,
        kind: "Setting",
        detail: pageLabel(setting.page),
        keywords: setting.words,
        actions: one("open", "Open", {
          kind: "settings",
          target: { page: setting.page, setting: setting.id },
          on: SHOWN_NOW,
        }),
      }),
    ),
    ...quarks
      .filter((quark) => quark.source.kind !== "matter")
      .map(
        (quark): PaletteEntry => ({
          id: `settings:quark:${quark.manifest.id}`,
          section: "settings",
          title: quarkName(quark),
          kind: "Settings",
          detail: "Settings",
          quark: quark.manifest.id,
          actions: one("open", "Open", {
            kind: "settings",
            target: { quark: quark.manifest.id },
            on,
          }),
        }),
      ),
  ];
}

/**
 * Every installed theme and background, each applied from the palette as
 * Settings → Appearance applies it, with the quark that brings it as its
 * detail, unless Matter ships that quark (`shipped`, by ID): then it is
 * Matter's own, as Settings → Appearance says. Items, so the palette at rest
 * shows what the person uses before these.
 */
export function appearanceEntries(
  themes: readonly ThemeRecord[],
  backgrounds: readonly BackgroundChoice[],
  shipped: ReadonlySet<string> = new Set(),
): PaletteEntry[] {
  return [
    ...themes.map(
      (theme): PaletteEntry => ({
        id: `theme:${theme.id}`,
        section: "items",
        title: theme.name,
        kind: "Theme",
        ...(theme.quark && !shipped.has(theme.quark.id) ? { detail: theme.quark.title } : {}),
        keywords: [theme.palette.mode === "dark" ? "Dark" : "Light"],
        actions: one("use", "Use", { kind: "theme", theme: theme.id }),
      }),
    ),
    ...backgrounds.map(
      (background): PaletteEntry => ({
        id: `background:${background.key}`,
        section: "items",
        title: background.title,
        kind: "Background",
        ...(background.quark.source.kind === "matter"
          ? {}
          : { detail: quarkName(background.quark) }),
        actions: one("use", "Use", { kind: "background", background: background.ref }),
      }),
    ),
    ...(backgrounds.length
      ? [
          {
            id: "background:none",
            section: "items",
            title: "No background",
            kind: "Background",
            keywords: ["None", "Plain"],
            actions: one("use", "Use", { kind: "background", background: null }),
          } satisfies PaletteEntry,
        ]
      : []),
  ];
}

/** The appearance a theme's or background's entry asks for: the person's,
 * with that one choice changed, as Settings → Appearance changes it. */
export function appearanceAfter(
  appearance: Appearance,
  target: Extract<PaletteTarget, { kind: "theme" | "background" }>,
  themes: Themes,
): Appearance {
  return target.kind === "theme"
    ? withTheme(appearance, themes, target.theme)
    : { ...appearance, backdrop: target.background };
}

/** What an element that keeps its keys sets (a terminal, for its shell's):
 * while the focus is in it, off a Mac, Ctrl and a letter (Ctrl+K) stay its. */
const KEEPS_KEYS = "[data-matter-keeps-keys]";

/** Whether the focus at `element` is in an element that keeps its keys. */
export const keepsShellKeys = (element: Element | null): boolean =>
  element?.closest(KEEPS_KEYS) != null;
