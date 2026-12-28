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
import { MATTER_INSTRUCTIONS } from "../src/sdk/matter-instructions.ts";

const bytes = (value: unknown) =>
  Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value), "utf8");

it("what connecting costs an agent: the host's list, the instructions and the guide's index", () => {
  // The endpoint lists Matter's own tools, then each running quark's.
  const host = listedTools([], true, false, HOST_VIEWER);
  console.info("MCP bytes", {
    host: bytes({ tools: host }),
    instructions: bytes(MATTER_INSTRUCTIONS),
    guideIndex: bytes(quarkGuide({ home: "/home" }).read()),
  });
  // The ordinary listing carries no transport identity annotations.
  // Measured 35,231 (2026-12-28), past 35,000, with connectors in them and
  // a schedule's `text` described; 34,682 (2026-12-27), past 34,000, with scripts
  // over quarks' tools (matter_script, and matter_schedule_set's `script`
  // and `uses`; 33,090 before).
  expect(bytes({ tools: host })).toBeLessThanOrEqual(35_500);
  // 725 bytes, with a schedule reading Claude's and Codex's connectors, which an
  // agent that holds its tools back wouldn't learn; 642 with watching something sent to schedules (638 before; 625
  // before an installed quark that fits came before a new one; 585 with Remote access's line alone, 1,613 before, 2,234 with
  // Appearance's skill listed).
  expect(bytes(MATTER_INSTRUCTIONS)).toBeLessThanOrEqual(730);
  // 1,648 bytes (2026-12-05), the index, with the design topic's line
  // (1,612 before, with the subagents topic's line; 1,557 before that;
  // 7,171 before that, the starter's tutorial first).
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
  console.info("Antigravity's listing, as agy measures it", total);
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
  console.info("Agents guide bytes", bytes(agents));
  // 8,227 (2026-11-25) with the worktrees a quark gives its agents' subagents (481);
  // 8,315 (2026-11-30) with what access "read" keeps out of its folder (88);
  // 8,442 (2026-12-10) with a window's own place for Beside (112).
  expect(bytes(agents)).toBeLessThanOrEqual(8_445);
});

it("the guide's design topic stays within its budget", () => {
  const design = quarkGuide({ home: "/home" }).read("design");
  console.info("Design guide bytes", bytes(design));
  // 2,832 (2026-12-05): what a person meets in a quark's window, from the
  // lessons of building quarks: the ten-second test, one layout, no intro.
  expect(bytes(design)).toBeLessThanOrEqual(3_000);
});

it("the guide's subagents topic stays within its budget, and the start answer points to it", () => {
  const subagents = quarkGuide({ home: "/home" }).read("subagents");
  console.info("Subagents guide bytes", bytes(subagents));
  // 1,404 (2026-11-30): what each report's first line means, moved from every
  // start's answer (568 bytes each), which now points here.
  expect(bytes(subagents)).toBeLessThanOrEqual(1_500);
  const started = startedText("Review", "codex", ["gpt", "high"]);
  // 485 (2026-11-30), 981 while it carried the whole list.
  expect(bytes(started)).toBeLessThanOrEqual(520);
  expect(started).toContain("topic subagents");
});
