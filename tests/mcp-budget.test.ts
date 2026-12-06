// What Matter's tools cost an agent as it connects, on real output: the
// host's list, Matter's instructions and the guide's default, each held to a
// round ceiling with room to change.
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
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
import { runQuark } from "../src/testing/index.ts";

const bytes = (value: unknown) =>
  Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value), "utf8");

it.live(
  "what connecting costs an agent: the host's list, with the starter, the instructions and the guide's index",
  () =>
    Effect.gen(function* () {
      // The endpoint lists Matter's own tools, then each running quark's.
      const quark = yield* runQuark({ folder: "templates/quark" });
      const host = listedTools([], true, false, HOST_VIEWER);
      const tools = [...host, ...(yield* quark.tools)];
      console.info("MCP bytes", {
        host: bytes({ tools: host }),
        withStarter: bytes({ tools }),
        instructions: bytes(MATTER_INSTRUCTIONS),
        guideIndex: bytes(quarkGuide({ home: "/home" }).read()),
      });
      // The ordinary listing carries no transport identity annotations.
      // Measured 26,621 bytes (2026-11-15): 24,891 before an agent was given
      // what the person's rows do, as T3 Code's agents have it:
      // a schedule changed or paused through matter_schedule_set (was _add,
      // +270) and run now (matter_schedule_run, 460), and a quark turned on or
      // off (matter_quark_switch, 529) or a failed one started again
      // (matter_quark_restart, 468). The six subagent tools are 3,861 of it
      // (3,804 before they took a helper by its name, 2026-11-15); on Claude
      // only their start loads first. 27,582 (2026-11-20) with Remote access
      // read and turned (matter_remote_access, matter_remote_access_set: 961);
      // 28,090 (2026-11-21) with a device's pairing asked of the person
      // (matter_remote_access_pair: 508), past the old ceiling of 27 KiB;
      // 29,563 (2026-11-20) with Settings → Computers' read, rename and
      // removal (matter_computers, _rename, _remove: 1,473); 30,026 with a
      // computer's adding asked of the person (matter_computer_add: 463);
      // 30,629 with a computer's update (matter_computer_update); 31,117
      // (2026-11-21), past the old ceiling of 30 KiB, with agent links:
      // `on` on matter_engines and matter_subagent_start and the start's
      // `folder` there, an absolute path, their descriptions unchanged (400),
      // and what Y's half, the workshop's state and computer-record added.
      // 31,108 (2026-11-21) with `on` on matter_quarks, matter_quark_operations,
      // matter_quark_call and matter_window_open (455), its room found in
      // the words of those tools, matter_engines, matter_task and
      // matter_task_cancel and the shared `on` description; 31,094 with the
      // open's params said in fewer words, which its refusal now shows.
      // 31,032 with matter_computers saying this computer's update, its room
      // found in the words of the other computers tools. 31,648 (2026-11-23)
      // with a window's recording (matter_record, 616).
      // 31,956 (2026-11-25) with a subagent's worktree (isolation, 308).
      // 32,544 (2026-11-30) with a marketplace list pin's `list` on
      // matter_quark_install and matter_marketplaces.quark (+588).
      // 32,685 (2026-11-30) with matter_quarks compact default and `{ quark }`
      // detail parameter (+141); 32,689 with matter_remote_access ("Check
      // Remote access") and matter_html_preview ("Preview a page") titles (+4);
      // 32,733 with matter_quarks's update warning and `{ quark }` pointers (+44).
      // 32,942 (2026-11-30) with `on` on matter_quark_install,
      // matter_quark_install_folder and matter_screenshot (+209).
      // 33,090 (2026-12-06), past the old ceiling of 33,000, with Matter's
      // look read and changed (matter_appearance, +916: its `on` and a
      // background's quark and name are most of it).
      expect(bytes({ tools: host })).toBeLessThanOrEqual(34_000);
      // Measured 33,559 bytes with the starter (2026-11-30; 33,350 before
      // adding `on` to install and screenshot tools). 33,251 with the starter's
      // toggle and remove tools (its own +642), against a host of 31,992.
      // 34,349 (2026-12-06) with matter_appearance, past the old 33 KiB.
      expect(bytes({ tools })).toBeLessThanOrEqual(34 * 1024);
      // 638 bytes, with an installed quark that fits before a new one (625
      // before; 585 with Remote access's line alone, 1,613 before, 2,234 with
      // Appearance's skill listed).
      expect(bytes(MATTER_INSTRUCTIONS)).toBeLessThanOrEqual(640);
      // 1,648 bytes (2026-12-05), the index, with the design topic's line
      // (1,612 before, with the subagents topic's line; 1,557 before that;
      // 7,171 before that, the starter's tutorial first).
      expect(bytes(quarkGuide({ home: "/home" }).read())).toBeLessThanOrEqual(1_700);
    }),
);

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
  // 8,315 (2026-11-30) with what access "read" keeps out of its folder (88).
  expect(bytes(agents)).toBeLessThanOrEqual(8_330);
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
