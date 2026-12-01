import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { expect, test } from "vitest";
import { quarkCommands } from "../src/renderer/shortcuts/registry.ts";
import { manifestSchema } from "../src/sdk/build/manifest.ts";
import { COMMAND_LIMITS } from "../src/sdk/quark-commands.ts";

/** Whether a built manifest listing `commands` reads. */
const reads = (commands: readonly object[]) =>
  Result.isSuccess(
    Schema.decodeUnknownResult(manifestSchema, { onExcessProperty: "error" })({
      id: "notes",
      title: "Notes",
      version: "0.1.0",
      kit: "2026.11.30.05",
      description: "Keeps notes.",
      backend: { entry: "matter/backend.mjs" },
      icon: "matter/icon.svg",
      operations: [],
      commands,
    }),
  );
const command = { key: "add", title: "Add a note", keys: ["Mod+N"] };
const run = { run: { service: "notes.notes", member: "add" } };
const open = { open: "list", params: { new: true } };

test("a built manifest's command runs a method, opens a view or is a window's own, and never two", () => {
  expect(reads([command, { ...command, action: run }, { ...command, action: open }])).toBe(true);
  const wrong = [
    { action: { ...run, ...open } },
    // Params with no view to take them.
    { action: { params: { new: true } } },
    { action: {} },
    // The fields beside the command's own, as they were before `action`.
    run,
    open,
  ];
  for (const fields of wrong)
    expect([fields, reads([{ ...command, ...fields }])]).toEqual([fields, false]);
});

test("a manifest's commands, their titles and their keys are bounded", () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, n) => ({ ...command, key: `add${n}` }));
  expect(reads(many(COMMAND_LIMITS.commands))).toBe(true);
  expect(reads(many(COMMAND_LIMITS.commands + 1))).toBe(false);
  const titled = (chars: number) => reads([{ ...command, title: "T".repeat(chars) }]);
  expect([titled(COMMAND_LIMITS.titleChars), titled(COMMAND_LIMITS.titleChars + 1)]).toEqual([
    true,
    false,
  ]);
  const keyed = (keys: string[]) => reads([{ ...command, keys }]);
  expect([
    keyed(Array(COMMAND_LIMITS.keys).fill("Mod+N")),
    keyed(Array(COMMAND_LIMITS.keys + 1).fill("Mod+N")),
    keyed(["M".repeat(COMMAND_LIMITS.keyChars + 1)]),
  ]).toEqual([true, false, false]);
});

test("the registry reads each thing a manifest's command does", () => {
  const owner = { kind: "quark", quark: "notes", installation: "one", title: "Notes" } as const;
  const actions = quarkCommands(owner, [
    { ...command, action: run },
    { ...command, key: "list", action: open },
    { ...command, key: "focus" },
  ]).map(({ key, action }) => [key, action]);
  expect(actions).toEqual([
    ["add", { kind: "run", service: "notes.notes", member: "add" }],
    ["list", { kind: "open", view: "list", params: { new: true } }],
    ["focus", { kind: "window" }],
  ]);
});
