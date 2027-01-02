// What Matter's tools cost an agent as it connects, on real output: the
// host's list, Matter's instructions and the guide's default, each held to a
// round ceiling with room to change.
import { expect, it } from "@effect/vitest";
import {
  ANSWER_SUBAGENT_DESCRIPTION,
  READ_SUBAGENT_DESCRIPTION,
  SEND_SUBAGENT_DESCRIPTION,
  STOP_SUBAGENT_DESCRIPTION,
  SUBAGENT_DESCRIPTION,
  startedText,
  WAIT_SUBAGENT_DESCRIPTION,
} from "../src/agent/subagents.ts";
import { HOST_VIEWER } from "../src/quark-host/callers.ts";
import { quarkGuide } from "../src/quark-host/quark-guide.ts";
import { listedTools } from "../src/quark-host/quark-tools.ts";
import { MATTER_BRIEF, MATTER_INSTRUCTIONS, MATTER_TOLD } from "../src/sdk/matter-instructions.ts";

const bytes = (value: unknown) =>
  Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value), "utf8");

it("what connecting costs an agent: the host's list, the instructions and the guide's index", () => {
  // The endpoint lists Matter's own tools, then each running quark's.
  const host = listedTools([], true, false, HOST_VIEWER);
  // The ordinary listing carries no transport identity annotations.
  // Measured 35,355 (2026-12-29).
  expect(bytes({ tools: host })).toBeLessThanOrEqual(35_500);
  // Measured 726 (2026-12-29).
  expect(bytes(MATTER_INSTRUCTIONS)).toBeLessThanOrEqual(730);
  // Measured 823 (2027-01-02), with what it says they are for.
  expect(bytes(MATTER_TOLD)).toBeLessThanOrEqual(825);
  // Codex and Pi each cut a server's line at 250 characters.
  expect(MATTER_BRIEF.length).toBeLessThanOrEqual(200);
  // Measured 1,648 (2026-12-29).
  expect(bytes(quarkGuide({ home: "/home" }).read())).toBeLessThanOrEqual(1_700);
});

/** Where `agy` 1.5.17 cuts an MCP server's tools, as each tool's name,
 * description and parameters in compact JSON, summed smallest first: of
 * Matter's 179 (2026-11-26) it kept the 135 smallest, 61,778 bytes, and
 * dropped the 740-byte next and every larger one unsaid, on GPT-OSS, Gemini
 * and Claude models alike (`docs/architecture/agent-engines.md`, Antigravity). */
const AGY_KEEPS = 61_778;

it("Antigravity keeps every tool its session lists: Matter's own, under agy's cut", () => {
  const own = listedTools([], true, false, HOST_VIEWER).map(({ name, description, inputSchema }) =>
    bytes({ name, description, parameters: inputSchema }),
  );
  const total = own.reduce((sum, each) => sum + each, 0);
  // Measured 26,010 (2026-11-26), as agy saved them; a third under the cut
  // leaves Matter's own tools room to grow.
  expect(total).toBeLessThanOrEqual(Math.round((AGY_KEEPS * 2) / 3));
});

it("the helper tools stay small", () => {
  // A tool's description is two sentences, at most 240 bytes, as the kit holds a quark's.
  expect(bytes(SUBAGENT_DESCRIPTION)).toBeLessThanOrEqual(240);
  // The three found when needed say one thing each, in one line.
  for (const description of [
    READ_SUBAGENT_DESCRIPTION,
    SEND_SUBAGENT_DESCRIPTION,
    STOP_SUBAGENT_DESCRIPTION,
    ANSWER_SUBAGENT_DESCRIPTION,
    WAIT_SUBAGENT_DESCRIPTION,
  ])
    expect(bytes(description)).toBeLessThanOrEqual(100);
});

it("the guide's agents topic stays within its budget", () => {
  const agents = quarkGuide({ home: "/home" }).read("agents");
  // Measured 8,658 (2026-12-31): where an agent's conversation opens.
  expect(bytes(agents)).toBeLessThanOrEqual(8_660);
});

it("the guide's design topic stays within its budget", () => {
  const design = quarkGuide({ home: "/home" }).read("design");
  // 2,832 (2026-12-05): what a person meets in a quark's window, from the
  // lessons of building quarks: the ten-second test, one layout, no intro.
  expect(bytes(design)).toBeLessThanOrEqual(3_000);
});

it("the guide's subagents topic stays within its budget, and the start answer points to it", () => {
  const subagents = quarkGuide({ home: "/home" }).read("subagents");
  // Measured 1,404 (2026-12-29).
  expect(bytes(subagents)).toBeLessThanOrEqual(1_500);
  const started = startedText("Review", "codex", ["gpt", "high"]);
  // Measured 485 (2026-12-29).
  expect(bytes(started)).toBeLessThanOrEqual(520);
  expect(started).toContain("topic subagents");
});
