import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { expect } from "vitest";
import { MODES as CLAUDE_MODES } from "../src/agent/drivers/claude-sdk.ts";
import { MODES as CODEX_MODES } from "../src/agent/drivers/codex-config.ts";
import { ENGINE_MODES as OPENCODE_MODES } from "../src/agent/drivers/opencode-modes.ts";
import { PI_MODES } from "../src/agent/drivers/pi-catalogue.ts";
import { boundOf } from "../src/agent/subagents.ts";

const engines = ["claude", "codex", "opencode", "pi"] as const;
const declared = {
  claude: CLAUDE_MODES,
  codex: CODEX_MODES,
  opencode: OPENCODE_MODES,
  pi: PI_MODES,
};
type Posture = "plan" | "asks" | "edits" | "decides" | "own";
// The helper mapping's written ordering, independent of the native-mode
// comparator: Accept edits may fall back to asks, but never to Auto.
const noWider: Record<Posture, readonly Posture[]> = {
  plan: ["plan"],
  asks: ["plan", "asks"],
  edits: ["plan", "asks", "edits"],
  decides: ["plan", "asks", "decides"],
  own: ["plan", "asks", "edits", "decides", "own"],
};
const postures: Record<(typeof engines)[number], Record<string, Posture>> = {
  claude: {
    plan: "plan",
    default: "asks",
    acceptEdits: "edits",
    auto: "decides",
    bypassPermissions: "own",
  },
  codex: { plan: "plan", "read-only": "asks", agent: "decides", "agent-full-access": "own" },
  opencode: { plan: "plan", supervised: "asks", "auto-edit": "decides", "full-access": "own" },
  pi: { "read-only": "plan", asks: "asks", decides: "decides", own: "own" },
};
const rows = [
  ["bypassPermissions", "agent-full-access", "full-access", "own"],
  ["auto", "agent", "auto-edit", "decides"],
  ["default", "read-only", "supervised", "asks"],
  ["plan", "plan", "plan", "read-only"],
] as const;
const cases = engines.flatMap((from, index) =>
  [
    ...rows.map((row) => ({ from, mode: row[index], expected: row })),
    ...(from === "claude"
      ? [
          {
            from,
            mode: "acceptEdits",
            expected: ["acceptEdits", "read-only", "supervised", "asks"],
          },
        ]
      : [{ from, mode: "acceptEdits", expected: rows[3] }]),
    { from, mode: undefined, expected: rows[3] },
    { from, mode: "unknown", expected: rows[3] },
  ].flatMap((row) =>
    engines.flatMap((to, target) =>
      from === to ? [] : [{ ...row, to, expected: row.expected[target] }],
    ),
  ),
);

it.effect.each(cases)(
  "$from $mode → $to starts in $expected, never wider",
  ({ from, mode, to, expected }) =>
    Effect.gen(function* () {
      const actual = boundOf(
        { engine: from, modes: declared[from].map((entry) => entry.id), mode },
        { engine: to, modes: declared[to].map((entry) => entry.id) },
      );
      expect(actual).toBe(expected);
      expect(declared[to].some((entry) => entry.id === expected)).toBe(true);
      const bound = mode === undefined ? "plan" : (postures[from][mode] ?? "plan");
      expect(noWider[bound]).toContain(actual === undefined ? undefined : postures[to][actual]);
    }),
);
