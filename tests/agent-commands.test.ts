import { expect, test } from "vitest";
import { boundCommands } from "../src/agent/commands.ts";
import { rankPaths } from "../src/server/folder-entries.ts";
import {
  enterSends,
  matching,
  OFFER_MENU_MAX,
  replaced,
  triggerAt,
  withSkill,
} from "../src/ui/conversation/composing.ts";

test("an engine's commands are offered bounded, with exact repeats once and names never cut", () => {
  const advertised = [
    { name: "compact", description: "Compact the conversation" },
    { name: "compact", description: "Compact the conversation" },
    { name: "review", description: "Review changes", hint: "what to review" },
    { name: "", description: "Nameless" },
    { name: "x".repeat(300), description: "y".repeat(900) },
  ];
  const commands = boundCommands(advertised);
  expect(commands.slice(0, 2)).toEqual([
    { name: "compact", description: "Compact the conversation" },
    { name: "review", description: "Review changes", hint: "what to review" },
  ]);
  // A name too long to offer is left out: offering it cut would send another name.
  expect(commands).toHaveLength(2);
  const described = boundCommands([{ name: "long", description: "y".repeat(900) }]);
  expect(described[0]?.description).toHaveLength(500);
  const many = Array.from({ length: 1_100 }, (_, index) => ({
    name: `c${index}`,
    description: "",
  }));
  expect(boundCommands(many)).toHaveLength(1_000);
  expect(boundCommands(many.slice(0, 250))).toHaveLength(250);
});

test("what the box offers to complete is the word at the caret: a command at the message's start, a skill or a path anywhere", () => {
  expect(triggerAt("/", 1)).toEqual({ kind: "command", query: "", start: 0, end: 1 });
  expect(triggerAt("/comp", 3)).toEqual({ kind: "command", query: "co", start: 0, end: 5 });
  expect(triggerAt("  /comp", 7)).toMatchObject({ kind: "command", query: "comp", start: 2 });
  // A slash after words, or a path, is words.
  expect(triggerAt("hello /comp", 11)).toBeUndefined();
  expect(triggerAt("/usr/bin", 8)).toBeUndefined();
  expect(triggerAt("/compact now", 12)).toBeUndefined();
  expect(triggerAt("Read $pd and go", 8)).toEqual({ kind: "skill", query: "pd", start: 5, end: 8 });
  // A price is no skill.
  expect(triggerAt("It costs $5", 11)).toBeUndefined();
  expect(triggerAt("Look at @src/Comp please", 17)).toEqual({
    kind: "path",
    query: "src/Comp",
    start: 8,
    end: 17,
  });
  expect(triggerAt("mail a@b", 8)).toBeUndefined();
});

test("commands and skills that start with what is typed come first, in the engine's order", () => {
  const commands = [
    { name: "plan" },
    { name: "review" },
    { name: "$app-1:pr-review" },
    { name: "rename" },
  ];
  expect(matching(commands, "re").map((command) => command.name)).toEqual([
    "review",
    "rename",
    "$app-1:pr-review",
  ]);
  expect(matching(commands, "").map((command) => command.name)).toEqual([
    "plan",
    "review",
    "$app-1:pr-review",
    "rename",
  ]);
  expect(matching(commands, "zzz")).toEqual([]);
  const thousand = Array.from({ length: 1_000 }, (_, index) => ({ name: `cmd-${index}` }));
  expect(matching(thousand, "", OFFER_MENU_MAX)).toHaveLength(OFFER_MENU_MAX);
  expect(matching(thousand, "999", OFFER_MENU_MAX).map((command) => command.name)).toEqual([
    "cmd-999",
  ]);
});

test("a pick replaces the word typed of it and keeps the rest; a skill goes where its engine reads one", () => {
  expect(replaced("/rev", { start: 0, end: 4 }, "/review ")).toEqual({
    text: "/review ",
    caret: 8,
  });
  expect(replaced("/rev the diff", { start: 0, end: 4 }, "/review ")).toEqual({
    text: "/review the diff",
    caret: 8,
  });
  // A path's word leaves the words as they were around it.
  expect(replaced("Look at @src please", { start: 8, end: 12 }, "")).toEqual({
    text: "Look at please",
    caret: 8,
  });
  expect(replaced("Look at@src please", { start: 7, end: 11 }, "")).toEqual({
    text: "Look at please",
    caret: 7,
  });
  // Codex reads $name where it is; Claude reads a skill as the message's leading command.
  expect(
    withSkill("Read $pd now", { start: 5, end: 8 }, { name: "pdf", skill: "anywhere" }),
  ).toEqual({ text: "Read $pdf now", caret: 10 });
  expect(
    withSkill("Read $pd now", { start: 5, end: 8 }, { name: "pdf", skill: "leading" }),
  ).toEqual({ text: "/pdf Read now", caret: 5 });
});

test("the @ menu offers names that start with what is typed first, then names and paths holding it, shallow first", () => {
  const entries = [
    { path: "src/ui/conversation/Composer.tsx", folder: false },
    { path: "src/ui/conversation", folder: true },
    { path: "docs/composer-notes.md", folder: false },
    { path: "Composer.md", folder: false },
    { path: "src/my-composer", folder: true },
    { path: "README.md", folder: false },
  ];
  expect(rankPaths(entries, "comp").map((entry) => entry.path)).toEqual([
    "Composer.md",
    "docs/composer-notes.md",
    "src/ui/conversation/Composer.tsx",
    "src/my-composer",
  ]);
  expect(rankPaths(entries, "conversation/").map((entry) => entry.path)).toEqual([
    "src/ui/conversation/Composer.tsx",
  ]);
  // Nothing typed: the folder's top first, as many as shown.
  expect(rankPaths(entries, "", 2).map((entry) => entry.path)).toEqual([
    "README.md",
    "Composer.md",
  ]);
});

test("Enter sends as the person chose with keys, and never under a finger, where Return makes a line and Send sends", () => {
  const plain = { shift: false, alt: false, command: false };
  const command = { ...plain, command: true };
  const shift = { ...plain, shift: true };
  // [pointer, setting, keys held, text, sends]
  const table = [
    ["fine", "enter", plain, "one\ntwo", true],
    ["fine", "enter", shift, "one line", false],
    ["fine", "enter", command, "one line", true],
    ["fine", "mod-enter-multiline", plain, "one line", true],
    ["fine", "mod-enter-multiline", plain, "one\ntwo", false],
    ["fine", "mod-enter-multiline", command, "one\ntwo", true],
    ["fine", "mod-enter", plain, "one line", false],
    ["fine", "mod-enter", command, "one line", true],
    // Shift+Enter starts a line whatever the setting.
    ["fine", "enter", { ...command, shift: true }, "one line", false],
    // Under a finger nothing sends by Return, whatever the setting or the keys held.
    ["coarse", "enter", plain, "one line", false],
    ["coarse", "enter", command, "one line", false],
    ["coarse", "mod-enter-multiline", plain, "one line", false],
    ["coarse", "mod-enter-multiline", command, "one\ntwo", false],
    ["coarse", "mod-enter", command, "one line", false],
  ] as const;
  for (const [pointer, key, held, text, sends] of table)
    expect([pointer, key, held, text, enterSends(held, text, key, pointer === "coarse")]).toEqual([
      pointer,
      key,
      held,
      text,
      sends,
    ]);
});
