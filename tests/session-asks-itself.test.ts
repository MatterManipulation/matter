import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { presented } from "../src/agent/drivers/antigravity-turns.ts";
import { approvalOf as claudeApproval } from "../src/agent/drivers/claude-requests.ts";
import { askedOf } from "../src/agent/drivers/codex-requests.ts";
import type { ApprovalRequest } from "../src/agent/drivers/engine.ts";
import { approvalOf as opencodeApproval } from "../src/agent/drivers/opencode-requests.ts";
import { type EngineId, engineSpec } from "../src/agent/engines.ts";
import { MATTER_SERVER, MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { replay } from "./codex-replay.ts";
import { sessionHarness } from "./session-harness.ts";

/** Each engine's own request for one of Matter's tools, as its driver makes it. */
function requestOn(engine: EngineId, tool: string): ApprovalRequest {
  switch (engine) {
    case "claude":
      return claudeApproval(
        { requestId: "r1", toolUseID: "t1" },
        `mcp__${MATTER_SERVER}__${tool}`,
        { text: "Stand-up" },
        "/work",
      );
    case "codex": {
      const { table, root } = replay("answer", (line) => line.method === "item/started");
      const asked = askedOf(
        "mcpServer/elicitation/request",
        {
          threadId: root,
          turnId: "01a17943-e7e0-7f32-bb36-ecb50c034364",
          serverName: MATTER_SERVER,
          mode: "form",
          message: `Allow the matter MCP server to run tool "${tool}"?`,
          requestedSchema: { type: "object", properties: {} },
          _meta: { codex_approval_kind: "mcp_tool_call", tool_name: tool, tool_title: tool },
        },
        "5",
        table,
      );
      if (asked?.kind !== "approval") throw new Error("Codex asked no approval");
      return asked.card;
    }
    case "opencode":
      return opencodeApproval(
        { sessionID: "ses_root", id: "per_1", action: `${MATTER_SERVER}_${tool}`, resources: [] },
        undefined,
        [MATTER_SERVER],
        "/work",
      );
    default:
      // Pi's gate names Matter's tool on its ask, and the driver passes it on (`pi.ts`).
      return {
        id: "g1",
        title: tool,
        server: MATTER_SERVER,
        mcp: { server: MATTER_SERVER, tool },
        options: [
          { id: "allow", name: "Allow", kind: "allow_once" },
          { id: "decline", name: "Decline", kind: "reject_once" },
        ],
      };
  }
}

/** A quark's tool that asks the person on every call (`asks: true`). */
const PROPOSE = "matter_terminal_propose";

/** A session on `engine` in `access`, Matter's endpoint marking the schedule
 * tool and Terminal's propose as tools that ask the person themselves, and
 * `read` as ones that only read. */
const sessionOn = (
  engine: EngineId,
  saved: { access: "asks" | "decides"; read?: readonly string[] },
) =>
  Effect.gen(function* () {
    const { modes, readOnlyMode } = engineSpec(engine);
    const ids = [...Object.values(modes), readOnlyMode];
    const catalogue = {
      mode: modes[saved.access],
      modes: ids.map((id) => ({ id, name: id })),
      options: [],
      commands: [],
      images: false,
    };
    const h = yield* sessionHarness(
      { catalogue },
      {
        access: saved.access,
        deps: {
          engine,
          reads: () =>
            Effect.succeed({
              read: new Set(saved.read),
              asking: new Set([MATTER_TOOLS.scheduleSet, PROPOSE]),
            }),
        },
      },
    );
    yield* h.session.send({ text: "every morning at nine, ask me what I'm on" });
    const c = yield* h.opened;
    const p = yield* Queue.take(c.prompts);
    return { h, c, p };
  });

it.effect(
  "a tool that asks the person itself is asked once, by its own card: no engine asks about it first, in either asking mode, on Claude, Codex, OpenCode or Pi",
  () =>
    Effect.gen(function* () {
      for (const access of ["decides", "asks"] as const)
        for (const engine of ["claude", "codex", "opencode", "pi"] as const) {
          const { h, c } = yield* sessionOn(engine, { access });
          const answer = yield* c.host.approve(requestOn(engine, MATTER_TOOLS.scheduleSet));
          expect([access, engine, answer]).toMatchObject([access, engine, { unasked: true }]);
          expect(requestOn(engine, MATTER_TOOLS.scheduleSet).options).toContainEqual(
            expect.objectContaining({
              id: "option" in answer ? answer.option : "",
              kind: "allow_once",
            }),
          );
          expect((yield* h.session.view).approvals).toEqual([]);
          // One that asks only sometimes is asked about as the mode says.
          const install = yield* Effect.forkScoped(
            c.host.approve(requestOn(engine, MATTER_TOOLS.quarkInstallFolder)),
          );
          yield* h.whenView((view) => view.approvals.length === 1);
          yield* Fiber.interrupt(install);
        }
    }),
);

it.effect(
  "in an engine's read-only plan nothing changes: a tool that asks the person itself is asked about as any tool that isn't read",
  () =>
    Effect.gen(function* () {
      const { h, c } = yield* sessionOn("claude", { access: "asks" });
      // Claude moves itself into its plan, as it does: followed, it allows less.
      yield* c.emit({ kind: "mode", mode: "plan" });
      yield* h.whenView((view) => view.mode?.current === "plan");
      const asking = yield* Effect.forkScoped(
        c.host.approve(requestOn("claude", MATTER_TOOLS.scheduleSet)),
      );
      yield* h.whenView((view) => view.approvals.length === 1);
      // A quark's that asks the person: leaving the plan for it is asked first.
      const proposing = yield* Effect.forkScoped(c.host.approve(requestOn("claude", PROPOSE)));
      yield* h.whenView((view) => view.approvals.length === 2);
      yield* Fiber.interrupt(asking);
      yield* Fiber.interrupt(proposing);
    }),
);

it.effect(
  "Matter's quark call is judged as the operation it names: from the request's input, or from its step's where the engine's request has none",
  () =>
    Effect.gen(function* () {
      const named = { quark: "terminal", operation: "propose", input: { command: "ls" } };
      // Claude's request carries the call's input.
      const claude = yield* sessionOn("claude", { access: "asks" });
      const viaCall = claudeApproval(
        { requestId: "r2", toolUseID: "t2" },
        `mcp__${MATTER_SERVER}__${MATTER_TOOLS.quarkCall}`,
        named,
        "/work",
      );
      expect(yield* claude.c.host.approve(viaCall)).toMatchObject({ unasked: true });
      // One on another computer too, in a mode that isn't read-only.
      const there = claudeApproval(
        { requestId: "r3", toolUseID: "t3" },
        `mcp__${MATTER_SERVER}__${MATTER_TOOLS.quarkCall}`,
        { ...named, on: "Studio" },
        "/work",
      );
      expect(yield* claude.c.host.approve(there)).toMatchObject({ option: "allow", unasked: true });
      // OpenCode's names only Matter's quark call: its step carries what it calls.
      const { h, c, p } = yield* sessionOn("opencode", { access: "asks" });
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "call_1",
        report: {
          title: MATTER_TOOLS.quarkCall,
          mcp: { server: MATTER_SERVER, tool: MATTER_TOOLS.quarkCall },
          input: JSON.stringify(named),
          status: "pending",
        },
      });
      yield* h.whenEntry((entry) => entry.kind === "tool");
      const opencode = opencodeApproval(
        {
          sessionID: "ses_root",
          id: "per_2",
          action: `${MATTER_SERVER}_${MATTER_TOOLS.quarkCall}`,
          resources: [],
        },
        "call_1",
        [MATTER_SERVER],
        "/work",
      );
      expect(yield* c.host.approve(opencode)).toMatchObject({ unasked: true });
      // One it does ask the person about carries what the step says it calls:
      // its card may show away from that step.
      const close = { quark: "terminal", operation: "close", input: { id: "7" } };
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "call_2",
        report: {
          title: MATTER_TOOLS.quarkCall,
          mcp: { server: MATTER_SERVER, tool: MATTER_TOOLS.quarkCall },
          input: JSON.stringify(close),
          status: "pending",
        },
      });
      yield* h.whenEntry((entry) => entry.kind === "tool" && entry.input === JSON.stringify(close));
      const asked = yield* Effect.forkScoped(
        c.host.approve(
          opencodeApproval(
            {
              sessionID: "ses_root",
              id: "per_3",
              action: `${MATTER_SERVER}_${MATTER_TOOLS.quarkCall}`,
              resources: [],
            },
            "call_2",
            [MATTER_SERVER],
            "/work",
          ),
        ),
      );
      const shown = yield* h.whenView((view) => view.approvals.length === 1);
      expect(shown.approvals[0]?.input).toBe(JSON.stringify(close));
      yield* Fiber.interrupt(asked);
      // One naming an operation that doesn't ask is asked about as the mode says.
      const other = yield* Effect.forkScoped(
        claude.c.host.approve(
          claudeApproval(
            { requestId: "r3", toolUseID: "t3" },
            `mcp__${MATTER_SERVER}__${MATTER_TOOLS.quarkCall}`,
            { quark: "terminal", operation: "close" },
            "/work",
          ),
        ),
      );
      yield* claude.h.whenView((view) => view.approvals.length === 1);
      yield* Fiber.interrupt(other);
    }),
);

it.effect(
  "on Antigravity, Matter's quark call is judged as the operation it names: a read runs unasked in Asks before each change, and an asking one gets only its own card",
  () =>
    Effect.gen(function* () {
      const { h, c } = yield* sessionOn("antigravity", {
        access: "asks",
        read: [MATTER_TOOLS.quarkOperations, "matter_terminal_read"],
      });
      /** `agy`'s ask for one of Matter's tools, as its driver reports it
       * (`tests/fixtures/antigravity/approve.jsonl`): its arguments with
       * `agy`'s own `toolSummary`. */
      const agyAsks = (tool: string, args: Record<string, unknown>): ApprovalRequest => {
        const report = presented(
          {
            name: `mcp_${MATTER_SERVER}_${tool}`,
            title: `Run mcp_${MATTER_SERVER}_${tool}`,
            kind: "other",
            status: "pending",
            rawInput: { ...args, toolSummary: "Read the terminal" },
          },
          "/work",
        );
        return {
          id: tool,
          title: report.title ?? tool,
          server: MATTER_SERVER,
          ...(report.mcp ? { mcp: report.mcp } : {}),
          ...(report.input ? { input: report.input } : {}),
          options: [
            { id: "allow", name: "Allow", kind: "allow_once" },
            { id: "deny", name: "Deny", kind: "reject_once" },
          ],
        };
      };
      for (const request of [
        agyAsks(MATTER_TOOLS.quarkCall, { quark: "terminal", operation: "read" }),
        agyAsks(MATTER_TOOLS.quarkCall, { quark: "terminal", operation: "propose" }),
        agyAsks(MATTER_TOOLS.quarkOperations, { quark: "terminal" }),
      ])
        expect([request.input, yield* c.host.approve(request)]).toMatchObject([
          request.input,
          { option: "allow", unasked: true },
        ]);
      expect((yield* h.session.view).approvals).toEqual([]);
    }),
);
