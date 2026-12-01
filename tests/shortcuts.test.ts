import { expect, test } from "vitest";
import {
  bindAll,
  conflictsOf,
  matterCommands,
  quarkCommands,
  rebound,
  resolve,
  takenFrom,
  takenLine,
  tookKeys,
} from "../src/renderer/shortcuts/registry.ts";
import {
  chordOf,
  chordProblem,
  parseShortcut,
  pressMatches,
  sameChord,
  shortcutAria,
  shortcutLabel,
  shortcutText,
} from "../src/sdk/shortcuts.ts";

const chord = (text: string) => {
  const value = parseShortcut(text);
  if (typeof value === "string") throw new Error(value);
  return value;
};
const press = (key: string, extra = {}) => ({
  key,
  metaKey: true,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...extra,
});
const own = {
  kind: "quark",
  quark: "notes",
  installation: "install-notes",
  title: "Notes",
} as const;
const commands = () => [
  ...matterCommands(),
  ...quarkCommands(own, [{ key: "search", title: "Search notes", keys: ["Mod+K"] }]),
];

test("shortcuts parse, round trip and label on both platforms; plain typing is refused", () => {
  expect(chordProblem({ ...chord("Mod+K"), mod: false })).toEqual(expect.any(String));
  expect(parseShortcut("Shift+K")).toEqual(expect.any(String));
  expect(parseShortcut("Mod+Mod+K")).toEqual(expect.any(String));
  const keys = chord("Mod+Alt+Shift+ArrowUp");
  expect(parseShortcut(shortcutText(keys))).toEqual(keys);
  expect(shortcutLabel(keys, true)).toBe("⌥⇧⌘↑");
  expect(shortcutLabel(keys, false)).toBe("Ctrl+Alt+Shift+↑");
  // As aria-keyshortcuts names them: Mod is Meta on a Mac and Control elsewhere, once.
  expect(shortcutAria(keys, true)).toBe("Meta+Alt+Shift+ArrowUp");
  expect(shortcutAria(keys, false)).toBe("Control+Alt+Shift+ArrowUp");
  expect(shortcutAria(chord("Ctrl+K"), true)).toBe("Control+K");
  expect(sameChord(chord("Ctrl+K"), chord("Mod+K"), false)).toBe(true);
  expect(sameChord(chord("Ctrl+K"), chord("Mod+K"), true)).toBe(false);
});

test("matching and recording retain shifted punctuation and Mac Option letters", () => {
  const punctuation = press("?", { code: "Slash", shiftKey: true });
  expect(pressMatches(punctuation, chord("Mod+Shift+/"), true)).toBe(true);
  expect(chordOf(punctuation, true)).toEqual(chord("Mod+Shift+/"));
  const option = press("ƒ", { code: "KeyF", metaKey: false, altKey: true });
  expect(pressMatches(option, chord("Alt+F"), true)).toBe(true);
  expect(chordOf(option, true)).toEqual(chord("Alt+F"));
  expect(pressMatches(press("k", { ctrlKey: true }), chord("Mod+K"), true)).toBe(false);
});

test("conflicts keep both bindings and resolve defaults, explicit and latest choices", () => {
  const all = commands();
  const place = { inField: false, inShell: false };
  let bound = bindAll(all, []);
  expect(resolve(press("k"), bound, place, true)?.id).toBe("matter:palette");
  expect(conflictsOf(required(bound[4]), bound, true).map((c) => [c.other.id, c.wins])).toEqual([
    ["matter:palette", true],
  ]);
  bound = bindAll(all, [{ quark: own.installation, command: "search", keys: ["Mod+K"] }]);
  expect(resolve(press("k"), bound, place, true)?.id).toBe("install-notes:search");
  bound = bindAll(all, [
    { quark: own.installation, command: "search", keys: ["Mod+K"] },
    { command: "palette", keys: ["Mod+K"] },
  ]);
  expect(resolve(press("k"), bound, place, true)?.id).toBe("matter:palette");
  const other = quarkCommands({ ...own, installation: "another" }, [
    { key: "search", title: "Another", keys: ["Mod+K"] },
  ]);
  expect(conflictsOf(required(bindAll(other, [])[0]), bindAll(all.slice(4), []), true)).toEqual([]);
});

test("the row whose keys another runs says what they run now, in the system's words", () => {
  const bound = bindAll(commands(), [{ command: "palette", keys: ["Mod+F"] }]);
  const find = required(bound[3]);
  const palette = required(bound[0]);
  expect(takenFrom(find, bound, true).map((each) => takenLine(each, true))).toEqual([
    "⌘F now runs Search Matter.",
  ]);
  expect(takenFrom(find, bound, false).map((each) => takenLine(each, false))).toEqual([
    "Ctrl+F now runs Search Matter.",
  ]);
  // The one that runs says nothing.
  expect(takenFrom(palette, bound, true)).toEqual([]);
  // A quark's command is named with its quark; Matter's own by default runs over it.
  const notes = required(bindAll(commands(), [])[4]);
  expect(takenFrom(notes, bindAll(commands(), []), true)).toEqual([
    { by: expect.objectContaining({ id: "matter:palette" }), chord: chord("Mod+K") },
  ]);
  const late = bindAll(commands(), [
    { quark: own.installation, command: "search", keys: ["Mod+K"] },
  ]);
  expect(takenFrom(required(late[0]), late, true).map((each) => takenLine(each, true))).toEqual([
    "⌘K now runs Search notes (Notes).",
  ]);
});

test("only keys a change took, not ones taken before it, count as the change's", () => {
  const all = commands();
  const before = bindAll(all, []);
  const now = bindAll(all, [{ command: "palette", keys: ["Mod+F"] }]);
  expect(tookKeys("matter:find", now, before, true)).toBe(true);
  expect(tookKeys("matter:palette", now, before, true)).toBe(false);
  // Notes' Mod+K was Search Matter's before a change elsewhere and still is.
  const elsewhere = bindAll(all, [{ command: "away", keys: ["Alt+D"] }]);
  expect(tookKeys("install-notes:search", elsewhere, before, true)).toBe(false);
  // A reset can lose a row its keys to an older binding: the reset took them.
  const chosen = { command: "palette", keys: ["Mod+F"] } as const;
  const moved = bindAll(all, [chosen, { command: "find", keys: ["Mod+G"] }]);
  expect(tookKeys("matter:find", bindAll(all, [chosen]), moved, true)).toBe(true);
});

test("rebinding stays sparse, keeps other installations and allows no keys", () => {
  const command = required(commands()[4]);
  const previous = [{ command: "away", keys: ["Alt+D"] }];
  const changed = rebound(previous, command, [chord("Alt+F")], shortcutText, true);
  expect(changed).toEqual([
    ...previous,
    { quark: own.installation, command: "search", keys: ["Alt+F"] },
  ]);
  expect(rebound(changed, command, [chord("Mod+K")], shortcutText, true)).toEqual(previous);
  expect(bindAll([command], rebound(changed, command, [], shortcutText, true))[0]?.chords).toEqual(
    [],
  );
});

test("recording a command's own defaults to take them back from another keeps that choice, the latest", () => {
  const all = commands();
  const find = required(all.find((command) => command.id === "matter:find"));
  // Search Matter took Find's Mod+F; Find records Mod+F again.
  const taken = [{ command: "palette", keys: ["Mod+F"] }];
  const back = rebound(taken, find, [chord("Mod+F")], shortcutText, true);
  expect(back).toEqual([...taken, { command: "find", keys: ["Mod+F"] }]);
  expect(
    resolve(press("f"), bindAll(all, back), { inField: false, inShell: false }, true)?.id,
  ).toBe("matter:find");
  // With nobody else on them, its defaults stay unwritten.
  expect(rebound([], find, [chord("Mod+F")], shortcutText, true)).toEqual([]);
});

test("fields and non-Mac shells keep their keys unless the command allows the field", () => {
  const bound = bindAll(commands(), []);
  expect(
    resolve(press("k"), bound.slice(4), { inField: true, inShell: false }, true),
  ).toBeUndefined();
  expect(resolve(press("k"), bound, { inField: true, inShell: false }, true)?.id).toBe(
    "matter:palette",
  );
  expect(
    resolve(
      press("k", { metaKey: false, ctrlKey: true }),
      bound,
      { inField: false, inShell: true },
      false,
    ),
  ).toBeUndefined();
});

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Missing test value");
  return value;
}

test("a press is one key, so on a German keyboard Ctrl+Z is Z and never also the Y at its place", () => {
  const listed = quarkCommands(own, [
    { key: "undo", title: "Undo", keys: ["Mod+Z"] },
    { key: "redo", title: "Redo", keys: ["Mod+Y"] },
  ]);
  const bound = bindAll(listed, []);
  const qwertz = {
    key: "z",
    code: "KeyY",
    metaKey: false,
    ctrlKey: true,
    altKey: false,
    shiftKey: false,
  };
  expect(resolve(qwertz, bound, { inField: false, inShell: false }, false)?.key).toBe("undo");
  expect(chordOf(qwertz, false)?.key).toBe("z");
  expect(bound.flatMap((each) => conflictsOf(each, bound, false))).toEqual([]);
});
