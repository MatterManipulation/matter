import { randomUUID } from "node:crypto";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type { Entry, MessageDraft, QueuePlace } from "../../home/transcript.ts";
import { allowsNoMore, engineSpec } from "../engines.ts";
import { TOOL_TEXT_LIMIT, toolCallId, toolEntryId } from "../tool-calls.ts";
import { queuedEntry, type Turns } from "../turns.ts";
import { failure, type SessionError } from "./failures.ts";
import type { SessionJournal } from "./journal.ts";
import type { SessionState } from "./state.ts";

interface Port extends Pick<SessionState, "deps" | "live" | "view" | "set" | "lane" | "spawn"> {
  readonly turns: Turns;
  readonly journal: SessionJournal;
  latest(id: string): Effect.Effect<Entry | undefined>;
  record(entry: Entry, durable: boolean): Effect.Effect<boolean, SessionError>;
  place(): Effect.Effect<QueuePlace>;
  fromMatter(
    message: Extract<MessageDraft, { kind: "matter" }>,
    after?: string,
    accepts?: Effect.Effect<boolean>,
  ): Effect.Effect<void, SessionError>;
  /** The person's mode; none while it can't be read or before they chose. */
  readonly personsMode: Effect.Effect<string | undefined>;
}

/** The subagents of a conversation's engine itself, and the one rule a
 * helper takes from its parent: the mode it is bound by. */
export const makeSessionSubagents = Effect.fn("SessionSubagents.make")(function* (port: Port) {
  /** Whether the engine works outside any turn: a helper is a conversation
   * of its own, and keeps nothing of this one up. */
  const showBackground = Effect.fn("SessionSubagents.showBackground")(function* () {
    yield* port.set({ engineBackground: (yield* port.live)?.background ? true : undefined });
  });
  /** The mode a helper of this conversation is bound by, as `policy`
   * answers: the person's latest choice, which may wait for the turn's end,
   * else their mode, never the engine's own; and never more than the mode
   * the session is in now, while it has one. Resting, it is the person's
   * choice alone; none that can be read is none, which a helper reads as its
   * engine's read-only mode. Only a mode its driver declares is given. */
  const helperBound = Effect.fn("SessionSubagents.helperBound")(function* () {
    const { readOnlyMode, modes } = engineSpec(port.deps.engine);
    const chosen = (yield* port.view).mode?.choice?.value ?? (yield* port.personsMode);
    const live = yield* port.live;
    const bound = live ? narrower(yield* Ref.get(live.mode), chosen ?? readOnlyMode) : chosen;
    return bound !== undefined && port.deps.driver.modes.includes(bound) ? bound : undefined;
    /** The narrower of two of this engine's modes. Incomparable choices meet
     * at asks only when both admit it. Accept edits against Default or Auto,
     * and unknown choices, meet at read-only. */
    function narrower(current: string, choice: string) {
      const engine = port.deps.engine;
      if (allowsNoMore(engine, current, choice)) return current;
      if (allowsNoMore(engine, choice, current)) return choice;
      return allowsNoMore(engine, modes.asks, current) && allowsNoMore(engine, modes.asks, choice)
        ? modes.asks
        : readOnlyMode;
    }
  });
  /** The engine's own subagents still at work, a failed write's included,
   * which read as running once it's retried. A helper is a conversation of
   * its own, which a connection's end leaves alone. */
  const subagentRecords = Effect.fn("SessionSubagents.records")(function* () {
    const records = new Map(port.deps.transcript.list().map((entry) => [entry.id, entry]));
    for (const [id, entry] of yield* port.journal.pending) records.set(id, entry);
    return [...records.values()].filter(
      (entry) =>
        entry.kind === "tool" && entry.subagent?.state === "running" && !entry.subagent.helper,
    );
  });
  /** A connection is about to end, and every subagent of its engine still at
   * work ends with it: each reads stopped now, as nothing may report it later,
   * and the agent, which may be waiting for an answer, hears of those it
   * started. Written to the queue, which outlasts a quit, so it hears when
   * it next starts. */
  const endSubagents = Effect.fn("SessionSubagents.end")(function* (records?: Entry[]) {
    records ??= yield* subagentRecords();
    for (const entry of records) {
      if (entry.kind !== "tool" || entry.subagent?.state !== "running") continue;
      yield* port.turns.endSubagent(entry.id);
      if (entry.parent) continue;
      yield* port.record(
        queuedEntry(
          {
            kind: "matter",
            id: randomUUID(),
            text: `The subagent "${entry.subagent.description ?? entry.title}" stopped when its engine's connection ended, so no answer will come from it`,
          },
          yield* port.place(),
        ),
        true,
      );
    }
  });
  /** The person stops the subagent a call started: a helper, on any
   * engine, through its own conversation (`SessionDeps.helpers`), one of the
   * engine's own through its engine, whose agent hears so, from Matter
   * unless its engine says it itself. */
  const stopSubagent = Effect.fn("SessionSubagents.stop")(function* (
    entry: string,
  ): Effect.fn.Return<void, SessionError> {
    const record = yield* port.latest(entry);
    const helper = record?.kind === "tool" ? record.subagent?.helper : undefined;
    if (helper !== undefined && port.deps.helpers)
      return yield* port.deps.helpers.stopRow(helper, entry);
    const { live, call, name, accepted } = yield* port.lane(
      Effect.gen(function* () {
        const record = yield* port.latest(entry);
        const live = yield* port.live;
        const call = live && toolCallId(live.session.id, entry);
        if (
          record?.kind !== "tool" ||
          record.subagent?.state !== "running" ||
          !live ||
          call === undefined
        )
          return yield* Effect.fail(notStoppable("It may have ended already."));
        const name = record.subagent.description ?? record.title;
        return { live, call, name, accepted: yield* port.turns.prepareSubagentStop(entry) };
      }),
    );
    const stop = live.session.stopSubagent;
    if (!stop) return yield* Effect.fail(notStoppable());
    const stopped = yield* live.link.scoped(stop(call));
    yield* port.lane(accepted);
    if (stopped.told) return;
    yield* port.fromMatter({
      kind: "matter",
      id: randomUUID(),
      text: `The person stopped the subagent "${name}"`,
      report: entry,
    });
  });
  /** The commands its agent left running in the background, as its engine
   * says them (`session`, its ID): each by its call's record, since that call
   * began, or since first said where it has none. */
  const showCommands = Effect.fn("SessionSubagents.showCommands")(function* (
    session: string,
    commands: readonly { call: string; command: string }[],
  ) {
    const shown = (yield* port.view).backgroundCommands ?? [];
    const now = yield* Clock.currentTimeMillis;
    const next = [];
    for (const { call, command } of commands) {
      const entry = toolEntryId(session, call);
      const since =
        shown.find((each) => each.call === entry)?.since ?? (yield* port.latest(entry))?.at ?? now;
      next.push({ call: entry, command: command.slice(0, TOOL_TEXT_LIMIT), since });
    }
    yield* port.set({ backgroundCommands: next.length > 0 ? next : undefined });
  });
  /** The person stops a command its agent left running in the background,
   * by its call's record. Its engine tells its agent nothing of it, so Matter
   * does: it hears the command ended, rather than waiting on it. */
  const stopCommand = Effect.fn("SessionSubagents.stopCommand")(function* (
    entry: string,
  ): Effect.fn.Return<void, SessionError> {
    const { live, call, command } = yield* port.lane(
      Effect.gen(function* () {
        const live = yield* port.live;
        const shown = (yield* port.view).backgroundCommands?.find((each) => each.call === entry);
        const call = live && toolCallId(live.session.id, entry);
        if (!live || !shown || call === undefined)
          return yield* Effect.fail(commandNotStoppable("It may have ended already."));
        return { live, call, command: shown.command };
      }),
    );
    const stop = live.session.stopCommand;
    if (!stop) return yield* Effect.fail(commandNotStoppable());
    // One that ended as the person pressed was stopped by nobody: its end is its agent's news.
    const { stopped } = yield* live.link.scoped(stop(call));
    if (!stopped) return;
    yield* port.fromMatter({
      kind: "matter",
      id: randomUUID(),
      text: `The person stopped your background command: ${command}`,
    });
  });
  return {
    showBackground,
    showCommands,
    helperBound,
    subagentRecords,
    endSubagents,
    stopSubagent,
    stopCommand,
  };
});

const commandNotStoppable = (guidance?: string) =>
  failure("COMMAND_NOT_STOPPABLE", "This command can't be stopped", {
    ...(guidance ? { guidance } : {}),
  });

const notStoppable = (guidance?: string) =>
  failure("SUBAGENT_NOT_STOPPABLE", "This subagent can't be stopped", {
    ...(guidance ? { guidance } : {}),
  });
