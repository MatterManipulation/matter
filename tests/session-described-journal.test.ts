import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { publicEntry } from "../src/agent/public-agent.ts";
import { toolEntryId } from "../src/agent/tool-calls.ts";
import { MATTER_SERVER } from "../src/sdk/matter-names.ts";
import { sessionHarness } from "./session-harness.ts";

const LINE = "Move Launch plan from Doing to Done";
const MOVE = "matter_board_move";

/** A whole session whose engine calls Matter's `MOVE` and asks the person
 * first; main describes it as `LINE`. Answers what the session kept and what
 * a quark reading its agent's journal reads, once the person answered. */
const answered = (decision: "allow" | "deny", ended: "completed" | "failed" = "completed") =>
  Effect.gen(function* () {
    const h = yield* sessionHarness(
      {},
      { access: "asks", deps: { describe: () => Effect.succeed(LINE) } },
    );
    yield* h.session.send({ text: "Move it" });
    const c = yield* h.opened;
    const p = yield* Queue.take(c.prompts);
    const tool = { title: `mcp__matter__${MOVE}`, mcp: { server: MATTER_SERVER, tool: MOVE } };
    yield* c.emit({
      kind: "tool",
      turn: p.turn,
      call: "t1",
      report: { ...tool, status: "pending" },
    });
    const asking = yield* Effect.forkScoped(
      c.host.approve({
        id: "a",
        call: "t1",
        title: tool.title,
        server: MATTER_SERVER,
        mcp: tool.mcp,
        input: '{"card":"c1","to":"Done"}',
        options: [
          { id: "yes", name: "Allow", kind: "allow_once" },
          { id: "no", name: "Decline", kind: "reject_once" },
        ],
      }),
    );
    const card = yield* h.whenView((v) => v.approvals[0]?.described === LINE);
    yield* h.session.answer(card.approvals[0]?.id ?? "", decision === "allow" ? "yes" : "no");
    yield* Fiber.join(asking);
    const status = decision === "allow" ? ended : "declined";
    yield* c.emit({ kind: "tool", turn: p.turn, call: "t1", report: { status } });
    yield* h.finish(c, p.turn);
    const id = toolEntryId("fake-1", "t1");
    const kept = h.of("tool").find((entry) => entry.id === id);
    return { kept, read: [...h.of("tool"), ...h.of("answer")].map(publicEntry) };
  });

it.effect("an allowed call that ran keeps its line on its own record, which its quark reads", () =>
  Effect.gen(function* () {
    const { kept, read } = yield* answered("allow");
    expect(kept).toMatchObject({ status: "completed", described: LINE });
    expect(read).toContainEqual(expect.objectContaining({ kind: "tool", described: LINE }));
    // The answer's record never carries it.
    expect(read.filter((entry) => entry.kind === "answer")).toEqual([
      expect.not.objectContaining({ described: expect.anything() }),
    ]);
  }),
);

it.effect("a declined call keeps its tool's title: no record, kept or read, has the line", () =>
  Effect.gen(function* () {
    const { kept, read } = yield* answered("deny");
    expect(kept).toMatchObject({ status: "declined" });
    expect(JSON.stringify(kept)).not.toContain(LINE);
    expect(JSON.stringify(read)).not.toContain(LINE);
  }),
);

it.effect(
  "an allowed call refused before it ran (its action turned off meanwhile) keeps its tool's title",
  () =>
    Effect.gen(function* () {
      const { kept, read } = yield* answered("allow", "failed");
      expect(kept).toMatchObject({ status: "failed" });
      expect(JSON.stringify(read)).not.toContain(LINE);
    }),
);
