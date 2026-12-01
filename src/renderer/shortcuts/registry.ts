import type { ManifestCommand } from "../../sdk/build/manifest.ts";
import type { ShortcutBinding } from "../../sdk/preferences.ts";
import { SEARCH_KEYS } from "../../sdk/search-keys.ts";
import {
  type Chord,
  type KeyPress,
  parseShortcut,
  pressMatches,
  sameChord,
  shortcutLabel,
} from "../../sdk/shortcuts.ts";

/** Whose a command is: Matter's, or a quark's installation's. */
export type CommandOwner =
  | { readonly kind: "matter" }
  | {
      readonly kind: "quark";
      readonly quark: string;
      readonly installation: string;
      readonly title: string;
    };

/** What a command does when its keys are pressed or the palette runs it. */
type CommandAction =
  /** One of Matter's, handled by the shell. */
  | { readonly kind: "matter" }
  /** A method of its quark's that takes no input. */
  | { readonly kind: "run"; readonly service: string; readonly member: string }
  /** A view of its quark's, opened. */
  | { readonly kind: "open"; readonly view: string; readonly params?: unknown }
  /** A window's own, handled by `useCommand` in the window in front. */
  | { readonly kind: "window" };

/** A command in the one registry: Matter's own and each running quark's. */
export interface Command {
  /** Unique: `matter:<key>` or `<installation>:<key>`. */
  readonly id: string;
  readonly key: string;
  readonly owner: CommandOwner;
  readonly title: string;
  readonly defaults: readonly Chord[];
  /** It runs while a text field has the focus too. */
  readonly inFields: boolean;
  readonly action: CommandAction;
  /** Whether the search box lists it: always, never (the box's own, which
   * would only open the box again), or while a conversation is in the window
   * in front (Find, which is for that conversation). */
  readonly searched: "always" | "never" | "inConversation";
}

/** A command's identity as preferences keep it. */
const commandId = (owner: CommandOwner, key: string) =>
  `${owner.kind === "matter" ? "matter" : owner.installation}:${key}`;
const bindingId = (binding: ShortcutBinding) => `${binding.quark ?? "matter"}:${binding.command}`;

/** Matter's own commands, the keys its windows answer to wherever the
 * person is, with their default shortcuts. */
const MATTER_COMMANDS = [
  { key: "palette", title: "Search Matter", keys: [SEARCH_KEYS], searched: "never" },
  { key: "settings", title: "Open Settings", keys: ["Mod+,"], searched: "always" },
  // The same keys bring them back: the name says the one thing a person does first.
  { key: "away", title: "Put windows away", keys: ["Mod+Shift+D"], searched: "always" },
  {
    key: "find",
    title: "Find in the conversation",
    keys: ["Mod+F"],
    searched: "inConversation",
  },
] as const;
export type MatterCommand = (typeof MATTER_COMMANDS)[number]["key"];

const chords = (keys: readonly string[]): Chord[] =>
  keys.flatMap((text) => {
    const chord = parseShortcut(text);
    return typeof chord === "string" ? [] : [chord];
  });

export const matterCommands = (): Command[] =>
  MATTER_COMMANDS.map(({ key, title, keys, searched }) => ({
    id: commandId({ kind: "matter" }, key),
    key,
    owner: { kind: "matter" },
    title,
    defaults: chords(keys),
    inFields: true,
    action: { kind: "matter" },
    searched,
  }));

/** A quark's commands, from its manifest's (`ManifestCommand`). */
export const quarkCommands = (
  owner: Extract<CommandOwner, { kind: "quark" }>,
  listed: readonly ManifestCommand[],
): Command[] =>
  listed.map((command) => ({
    id: commandId(owner, command.key),
    key: command.key,
    owner,
    title: command.title,
    defaults: chords(command.keys),
    inFields: command.inFields === true,
    action: !command.action
      ? { kind: "window" }
      : "run" in command.action
        ? { kind: "run", ...command.action.run }
        : { kind: "open", view: command.action.open, params: command.action.params },
    searched: "always",
  }));

/** A command's keys now: the person's, or its defaults. `setAt` is where the
 * person's binding stands in the order they set them, the latest highest. */
export interface Bound {
  readonly command: Command;
  readonly chords: readonly Chord[];
  readonly setAt: number | undefined;
}

export function bindAll(commands: readonly Command[], set: readonly ShortcutBinding[]): Bound[] {
  const at = new Map(set.map((binding, index) => [bindingId(binding), index]));
  return commands.map((command) => {
    const index = at.get(command.id);
    const binding = index === undefined ? undefined : set[index];
    return binding
      ? { command, chords: chords(binding.keys), setAt: index }
      : { command, chords: command.defaults, setAt: undefined };
  });
}

/** Whether `a` and `b` can both answer one press: the same owner's, or one Matter's. */
const together = (a: Command, b: Command) =>
  a.owner.kind === "matter" ||
  b.owner.kind === "matter" ||
  (a.owner.kind === "quark" &&
    b.owner.kind === "quark" &&
    a.owner.installation === b.owner.installation);

/** Of two bound to the same keys, the one that runs: the one the person set
 * later, then one they set over a default, then Matter's over a quark's. */
const beats = (a: Bound, b: Bound) => {
  if (a.setAt !== b.setAt) return (a.setAt ?? -1) > (b.setAt ?? -1);
  return a.command.owner.kind === "matter" && b.command.owner.kind !== "matter";
};

/** The commands that share one of `bound`'s keys and can answer the same
 * press, each with whether it, rather than `bound`, runs. */
export function conflictsOf(
  bound: Bound,
  all: readonly Bound[],
  mac: boolean,
): { other: Command; chord: Chord; wins: boolean }[] {
  return all.flatMap((other) => {
    if (other.command.id === bound.command.id || !together(bound.command, other.command)) return [];
    const chord = bound.chords.find((mine) =>
      other.chords.some((theirs) => sameChord(mine, theirs, mac)),
    );
    return chord ? [{ other: other.command, chord, wins: beats(other, bound) }] : [];
  });
}

/** The keys of `bound`'s that another command runs in its place, each with that command. */
export const takenFrom = (
  bound: Bound,
  all: readonly Bound[],
  mac: boolean,
): { by: Command; chord: Chord }[] =>
  conflictsOf(bound, all, mac).flatMap(({ other, chord, wins }) =>
    wins ? [{ by: other, chord }] : [],
  );

/** The line under a command whose keys another took: what those keys run now. */
export const takenLine = ({ by, chord }: { by: Command; chord: Chord }, mac: boolean) =>
  `${shortcutLabel(chord, mac)} now runs ${by.title}${by.owner.kind === "quark" ? ` (${by.owner.title})` : ""}.`;

/** Whether going from `before` to `now` took keys from command `id`: keys
 * another command runs in its place now that none did before. */
export function tookKeys(
  id: string,
  now: readonly Bound[],
  before: readonly Bound[],
  mac: boolean,
): boolean {
  const taken = (all: readonly Bound[]) => {
    const bound = all.find(({ command }) => command.id === id);
    return bound ? takenFrom(bound, all, mac) : [];
  };
  const had = taken(before);
  return taken(now).some(
    ({ by, chord }) => !had.some((was) => was.by.id === by.id && sameChord(was.chord, chord, mac)),
  );
}

/** Where a press happens, as the registry's rules read it. */
export interface PressPlace {
  /** In a text field, which keeps the keys it types. */
  readonly inField: boolean;
  /** Off a Mac, in an element that keeps its keys (`data-matter-keeps-keys`,
   * a terminal), which keeps Ctrl and a letter for itself. */
  readonly inShell: boolean;
}

/** The command `press` runs among `candidates`, the commands that can
 * answer it where it happened, or none. */
export function resolve(
  press: KeyPress,
  candidates: readonly Bound[],
  place: PressPlace,
  mac: boolean,
): Command | undefined {
  let best: Bound | undefined;
  for (const bound of candidates) {
    if (place.inField && !bound.command.inFields) continue;
    const chord = bound.chords.find((each) => pressMatches(press, each, mac));
    if (!chord) continue;
    if (
      place.inShell &&
      !mac &&
      (chord.mod || chord.ctrl) &&
      !chord.alt &&
      !chord.shift &&
      /^[a-z]$/.test(chord.key)
    )
      continue;
    if (!best || beats(bound, best)) best = bound;
  }
  return best?.command;
}

/** `set` with `command` on `keys`, the latest; left out when they are its
 * defaults, unless another binding holds one of them: then keeping it, the
 * latest, is what takes them back. */
export function rebound(
  set: readonly ShortcutBinding[],
  command: Command,
  keys: readonly Chord[],
  text: (chord: Chord) => string,
  mac: boolean,
): ShortcutBinding[] {
  const rest = set.filter((binding) => bindingId(binding) !== command.id);
  const own =
    keys.length === command.defaults.length &&
    keys.every((chord, at) => {
      const given = command.defaults[at];
      return given !== undefined && sameChord(chord, given, mac);
    });
  const held = rest.some((binding) =>
    chords(binding.keys).some((theirs) => keys.some((mine) => sameChord(mine, theirs, mac))),
  );
  if (own && !held) return rest;
  return [
    ...rest,
    {
      ...(command.owner.kind === "quark" ? { quark: command.owner.installation } : {}),
      command: command.key,
      keys: keys.map(text),
    },
  ];
}
