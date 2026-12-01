// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/shared/src/keybindingMatching.ts

/**
 * A shortcut: the keys held and the one pressed, as Matter writes it
 * ("Mod+Shift+D"). `mod` is ⌘ on a Mac and Ctrl elsewhere, where `ctrl`
 * folds into it, since off a Mac Ctrl is the command key. `key` is a
 * lowercase character, or a named key's lowercase name ("arrowup", "f5").
 */
export interface Chord {
  readonly mod: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly key: string;
}

/** The keys a shortcut may end in besides a character, by their written names. */
const NAMED: Readonly<Record<string, string>> = {
  space: "Space",
  enter: "Enter",
  backspace: "Backspace",
  delete: "Delete",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  ...Object.fromEntries(Array.from({ length: 12 }, (_, at) => [`f${at + 1}`, `F${at + 1}`])),
};
const FUNCTION_KEY = /^f([1-9]|1[0-2])$/;
/** A character key: one code point that isn't a space. */
const CHARACTER = /^\S$/u;

/** Where a key's character is read from its place on the keyboard rather than
 * from what the layout types there, so ⇧ or another layout doesn't change it. */
const BY_PLACE: Readonly<Record<string, string>> = {
  Backquote: "`",
  Backslash: "\\",
  BracketLeft: "[",
  BracketRight: "]",
  Comma: ",",
  Equal: "=",
  Minus: "-",
  Period: ".",
  Quote: "'",
  Semicolon: ";",
  Slash: "/",
  ...Object.fromEntries(Array.from({ length: 10 }, (_, at) => [`Digit${at}`, `${at}`])),
};

/** Why `chord` can't be a shortcut, or nothing: it holds ⌘ (Ctrl), Ctrl or
 * Alt, or is a function key, so it never takes a key someone types. */
export function chordProblem(chord: Chord): string | undefined {
  if (chord.mod || chord.ctrl || chord.alt || FUNCTION_KEY.test(chord.key)) return undefined;
  return "A shortcut holds ⌘ or Ctrl, or Alt, or is a function key";
}

/** `text` read as a shortcut ("Mod+K", "Alt+Shift+ArrowUp"), or why it isn't one. */
export function parseShortcut(text: string): Chord | string {
  const parts = text.split("+");
  // "Mod++" ends in the plus key.
  if (parts.length > 1 && parts.at(-1) === "" && parts.at(-2) === "") parts.splice(-2, 2, "+");
  const held = { mod: false, ctrl: false, alt: false, shift: false };
  let key: string | undefined;
  for (const [at, part] of parts.entries()) {
    const word = part.toLowerCase();
    const modifier = (
      { mod: "mod", ctrl: "ctrl", alt: "alt", shift: "shift" } as Record<
        string,
        keyof typeof held | undefined
      >
    )[word];
    if (modifier && at < parts.length - 1) {
      if (held[modifier]) return `${text} holds ${part} twice`;
      held[modifier] = true;
      continue;
    }
    if (at < parts.length - 1)
      return `${text} holds ${JSON.stringify(part)}, which isn't Mod, Ctrl, Alt or Shift`;
    if (word in NAMED || CHARACTER.test(word)) key = word;
    else return `${text} ends in ${JSON.stringify(part)}, which isn't a key`;
  }
  if (key === undefined) return `${text} names no key`;
  const chord = { ...held, key };
  return chordProblem(chord) ?? chord;
}

/** `chord` as Matter writes it: the form `parseShortcut` reads. */
export function shortcutText(chord: Chord): string {
  const key =
    chord.key.length === 1 || FUNCTION_KEY.test(chord.key)
      ? chord.key.toUpperCase()
      : (WRITTEN[chord.key] ?? chord.key.charAt(0).toUpperCase() + chord.key.slice(1));
  return [chord.mod && "Mod", chord.ctrl && "Ctrl", chord.alt && "Alt", chord.shift && "Shift", key]
    .filter(Boolean)
    .join("+");
}

/** `chord` as `aria-keyshortcuts` names it on a Mac (`mac`) or elsewhere, where Mod is Control. */
export function shortcutAria(chord: Chord, mac: boolean): string {
  const text = shortcutText({ ...chord, mod: false, ctrl: false });
  const control = chord.ctrl || (chord.mod && !mac);
  return [chord.mod && mac && "Meta", control && "Control", text].filter(Boolean).join("+");
}

/** Named keys whose written name has a capital inside it. */
const WRITTEN: Readonly<Record<string, string>> = {
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  pageup: "PageUp",
  pagedown: "PageDown",
};

/** `chord` as the system writes shortcuts: "⌃⌥⇧⌘K" on a Mac, "Ctrl+Alt+Shift+K" elsewhere. */
export function shortcutLabel(chord: Chord, mac: boolean): string {
  const key = NAMED[chord.key] ?? chord.key.toUpperCase();
  if (mac)
    return `${chord.ctrl ? "⌃" : ""}${chord.alt ? "⌥" : ""}${chord.shift ? "⇧" : ""}${chord.mod ? "⌘" : ""}${key}`;
  return [
    chord.mod || chord.ctrl ? "Ctrl" : "",
    chord.alt ? "Alt" : "",
    chord.shift ? "Shift" : "",
    key,
  ]
    .filter(Boolean)
    .join("+");
}

/** Whether `a` and `b` are the same keys on a Mac (`mac`) or elsewhere, where Ctrl is Mod. */
export function sameChord(a: Chord, b: Chord, mac: boolean): boolean {
  const command = (chord: Chord) => (mac ? chord.mod : chord.mod || chord.ctrl);
  return (
    a.key === b.key &&
    command(a) === command(b) &&
    (!mac || a.ctrl === b.ctrl) &&
    a.alt === b.alt &&
    a.shift === b.shift
  );
}

/** What a keyboard event says, as far as a shortcut reads it. */
export interface KeyPress {
  readonly key: string;
  readonly code?: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly getModifierState?: (key: "AltGraph") => boolean;
}

/** A key pressed in a quark's web page, as main hears it before the page
 * does: always with the key's place on the keyboard, and never with whether
 * AltGr is held, which Electron doesn't say there. */
export type PagePress = Omit<KeyPress, "getModifierState" | "code"> & { readonly code: string };

/** The most shortcuts Matter takes from the keys pressed in a web page. */
export const PAGE_SHORTCUTS_LIMIT = 256;

const MODIFIER_KEYS = new Set(["Meta", "Control", "Alt", "Shift", "AltGraph", "OS", "CapsLock"]);

/** The one key a press is, for recording, matching and conflicts alike, so
 * two commands never both answer one press: a letter as the layout types it
 * (Z on a German keyboard is Z), else digits and punctuation by their place,
 * which ⇧ doesn't change, else the letter at its place (⌥ on a Mac types
 * another character), else the key's own name. */
function keyOf(press: KeyPress): string {
  const typed = press.key.toLowerCase();
  if (/^[a-z]$/.test(typed)) return typed;
  const placed = press.code ? BY_PLACE[press.code] : undefined;
  if (placed) return placed;
  const letter = press.code?.match(/^Key([A-Z])$/)?.[1];
  if (letter) return letter.toLowerCase();
  return typed === " " ? "space" : typed;
}

/** The chord a press makes, as recording a shortcut reads it; none for a
 * modifier alone, or off a Mac with the system's own key (Super) held. */
export function chordOf(press: KeyPress, mac: boolean): Chord | undefined {
  if (MODIFIER_KEYS.has(press.key) || (!mac && press.metaKey)) return undefined;
  const key = keyOf(press);
  if (!(key in NAMED) && !CHARACTER.test(key)) return undefined;
  return {
    mod: mac ? press.metaKey : press.ctrlKey,
    ctrl: mac && press.ctrlKey,
    alt: press.altKey,
    shift: press.shiftKey,
    key,
  };
}

/** Whether `press` is `chord` on a Mac (`mac`) or elsewhere. AltGr, which
 * types a character off a Mac, holds Ctrl and Alt and so is never one. */
export function pressMatches(press: KeyPress, chord: Chord, mac: boolean): boolean {
  if (!mac && press.getModifierState?.("AltGraph") && !/^[a-z0-9]$/i.test(press.key)) return false;
  const meta = mac && chord.mod;
  const ctrl = mac ? chord.ctrl : chord.mod || chord.ctrl;
  return (
    press.metaKey === meta &&
    press.ctrlKey === ctrl &&
    press.altKey === chord.alt &&
    press.shiftKey === chord.shift &&
    keyOf(press) === chord.key
  );
}
