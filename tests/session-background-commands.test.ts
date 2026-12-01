// The commands an agent leaves running in the background, as its conversation shows them, and the person's Stop of one.
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { publicState } from "../src/agent/public-agent.ts";
import { toolEntryId } from "../src/agent/tool-calls.ts";
import { sessionHarness, textOf } from "./session-harness.ts";

const commands = (...calls: string[]) => ({
  kind: "commands" as const,
  commands: calls.map((call) => ({ call, command: `run ${call}` })),
});

it.effect(
  "the conversation shows each background command its engine says runs, timed from its call, until it ends or the connection does; the person's Stop of one stops it and tells its agent",
  () =>
    Effect.gen(function* () {
      const stops = yield* Queue.unbounded<string>();
      const h = yield* sessionHarness({
        session: () =>
          Effect.succeed({
            stopCommand: (call) =>
              Queue.offer(stops, call).pipe(Effect.as({ stopped: call !== "gone" })),
          }),
      });
      yield* h.session.send({ text: "Start the server" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "serve",
        report: { title: "Start the server", toolKind: "execute", status: "completed" },
      });
      const called = yield* h.whenEntry((e) => e.kind === "tool");
      yield* h.finish(c, p.turn);
      const serve = toolEntryId("fake-1", "serve");
      yield* c.emit(commands("serve", "watch"));
      const shown = yield* h.whenView((view) => view.backgroundCommands !== undefined);
      expect(shown.backgroundCommands).toEqual([
        { call: serve, command: "run serve", since: called.at },
        { call: toolEntryId("fake-1", "watch"), command: "run watch", since: expect.any(Number) },
      ]);
      expect(publicState(shown, true).backgroundCommands).toEqual(shown.backgroundCommands);
      // Each keeps its time while the list changes round it.
      const watchSince = shown.backgroundCommands?.[1]?.since;
      yield* c.emit(commands("watch"));
      yield* h.whenView((view) => view.backgroundCommands?.length === 1);
      expect((yield* h.session.view).backgroundCommands?.[0]?.since).toBe(watchSince);
      yield* c.emit(commands("serve"));
      yield* h.whenView((view) => view.backgroundCommands?.[0]?.call === serve);
      yield* h.session.stopCommand(serve);
      expect(yield* Queue.take(stops)).toBe("serve");
      const told = yield* Queue.take(c.prompts);
      expect(textOf(told)).toContain("The person stopped your background command: run serve");
      yield* h.finish(c, told.turn);
      // One that ended as the person pressed stopped nothing: its agent hears nothing of a stop.
      yield* c.emit(commands("gone"));
      const gone = toolEntryId("fake-1", "gone");
      yield* h.whenView((view) => view.backgroundCommands?.[0]?.call === gone);
      yield* h.session.stopCommand(gone);
      expect(yield* Queue.take(stops)).toBe("gone");
      yield* h.session.send({ text: "And now?" });
      expect(textOf(yield* Queue.take(c.prompts))).toBe("And now?");
      yield* c.emit(commands());
      yield* h.whenView((view) => view.backgroundCommands === undefined);
      const refused = yield* Effect.flip(h.session.stopCommand(serve));
      expect(refused._tag).toBe("COMMAND_NOT_STOPPABLE");
      // The connection's end ends what it said runs.
      yield* c.emit(commands("serve"));
      yield* h.whenView((view) => view.backgroundCommands !== undefined);
      yield* c.end("Claude Code exited");
      yield* h.whenView((view) => view.backgroundCommands === undefined);
    }),
);
