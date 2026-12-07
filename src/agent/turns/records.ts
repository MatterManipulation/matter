import { randomUUID } from "node:crypto";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type { CardRowEntry, PageDraft, PlanEntry, ToolEntry } from "../../home/transcript.ts";
import type { HelperElsewhere, Unheard } from "../../sdk/agent-entries.ts";
import { MATTER_TOOL_TITLES, MATTER_TOOLS } from "../../sdk/matter-names.ts";
import type { EngineEvent, TurnEnd } from "../drivers/engine.ts";
import type { EngineId } from "../engines.ts";
import type { CallShows, UnderCall } from "../protocol.ts";
import {
  appendToolOutput,
  applyToolReport,
  cardRowId,
  keptOutput,
  subagentLine,
  toolEntryId,
} from "../tool-calls.ts";
import {
  type CompactionEntry,
  final,
  type Running,
  runningOf,
  type Streamed,
  type TurnPort,
  type TurnSink,
  type TurnState,
  type UpdateSource,
  withoutKey,
} from "./state.ts";

/** A helper's row as its one writer gives it: everything the row draws. */
export interface HelperRow {
  /** Its ID here, or where it works on another computer. */
  helper: string | HelperElsewhere;
  description: string;
  runs?: NonNullable<NonNullable<ToolEntry["subagent"]>["runs"]>;
  summary?: string;
  state: NonNullable<ToolEntry["subagent"]>["state"];
  /** Running, its own turn does nothing while what it started goes on. */
  waits?: true;
  /** On another computer: what it waits on the person for there. */
  asks?: "approval" | "input";
  /** On another computer, at work: why that computer isn't heard now. */
  unheard?: Unheard;
  /** When its current work began: its latest turn's start, or the message
   * waiting to begin one, as its own conversation says. */
  startedAt?: number;
  /** When it ended, as its own conversation's turn says. */
  endedAt?: number;
  /** Its report, which its row's call answers with, once it ends. */
  report?: string;
}

interface Port {
  started(id: string, message: string | undefined, port: TurnPort): Effect.Effect<void>;
  answered(turn: Running, end: TurnEnd): Effect.Effect<boolean | undefined>;
  read(): Effect.Effect<void>;
  boundary(): Effect.Effect<void>;
  /** A message typed in another client started turn `id`, which the engine began. */
  typed(id: string): Effect.Effect<void>;
}
export function makeTurnRecords(
  state: TurnState,
  sink: TurnSink,
  sessionId: Effect.Effect<string>,
  engine: EngineId,
  turns: Port,
) {
  const subagentStops = Ref.makeUnsafe(new Map<string, { accepted: boolean; ended: boolean }>());
  type RequestKind = "approval" | "question";
  // A card can open and go before its asking step's record arrives (tool
  // events wait behind the journal). Its withdrawal is kept for that exact
  // call and written when the record comes: the latest 64, gone with the
  // session. No card ever waits on this.
  const EARLY_WITHDRAWALS = 64;
  const withdrawnEarly = Ref.makeUnsafe(new Map<string, RequestKind>());
  const withdrawal = (kind: RequestKind) => `The helper ended before this ${kind} was answered.`;
  const current = Ref.get(state.refs.standing).pipe(Effect.map(runningOf));
  const records = {
    /** A page the agent showed (`matter_html_render`), in the running turn where
     * it called for it, even one being stopped: the call it answers was the
     * agent's. What the agent writes next starts below it. False when it
     * couldn't be written now. */
    page: Effect.fn("Turns.page")(function* (draft: PageDraft): Effect.fn.Return<boolean> {
      yield* records.endStreams(undefined);
      return yield* sink.record(
        {
          kind: "page",
          id: randomUUID(),
          at: Date.now(),
          turn: (yield* current)?.id ?? null,
          ...draft,
          engine: engine,
        },
        true,
      );
    }),

    /** One event from the engine's session, as `port` reaches it: a turn's
     * start and end, its words, thinking, tools, plans, subagents and
     * compactions. What the session itself reports (usage, limits, modes) is
     * its session's, not a turn's. */
    update: Effect.fn("Turns.update")(function* (
      event: EngineEvent,
      port: TurnPort,
    ): Effect.fn.Return<void> {
      const sourceEngine = engine;
      const session = yield* sessionId;
      const from: UpdateSource = port;
      switch (event.kind) {
        case "turn-started":
          return yield* turns.started(event.turn, event.message, port);
        case "turn-ended": {
          const turn = yield* current;
          if (turn?.id === event.turn) yield* turns.answered(turn, event.end);
          return;
        }
        case "text":
        case "thought": {
          if (!(yield* records.owns(event, session))) return;
          const parent = records.parentId(event.parent, session);
          if (!parent) yield* turns.read();
          // The agent answering ends the person's words typed elsewhere.
          if (!parent) yield* records.close("remote:");
          yield* records.stream(`${event.kind}:${parent ?? ""}`, event.message, (id, at) =>
            event.kind === "text"
              ? {
                  kind: "agent",
                  id,
                  at,
                  turn: event.turn,
                  ...(parent ? { parent } : {}),
                  text: "",
                  engine: sourceEngine,
                }
              : {
                  kind: "thought",
                  id,
                  at,
                  turn: event.turn,
                  ...(parent ? { parent } : {}),
                  text: "",
                  engine: sourceEngine,
                },
          );
          const open = (yield* Ref.get(state.refs.streams)).get(`${event.kind}:${parent ?? ""}`);
          if (!open) return;
          const entry = {
            ...open.entry,
            text: open.entry.text + event.delta,
            ...(event.kind === "text" && event.final ? { final: true as const } : {}),
          } as Streamed;
          yield* Ref.set(
            state.refs.streams,
            new Map(yield* Ref.get(state.refs.streams)).set(`${event.kind}:${parent ?? ""}`, {
              ...open,
              entry,
            }),
          );
          yield* sink.record(entry, false);
          return;
        }
        // Live, the person's words come only for a message typed in another
        // client of the session (Remote Control): one the engine began a turn
        // for starts it, and one it took into a running turn joins it.
        case "remote-message": {
          yield* records.close("text:");
          yield* records.close("thought:");
          const running = yield* current;
          const own = running && !running.message ? running : undefined;
          let claimed = false;
          yield* records.stream("remote:", event.message, (id, at) => {
            claimed = own !== undefined;
            return {
              kind: "user",
              id,
              at,
              text: "",
              delivery: { state: "accepted", turn: own?.id ?? randomUUID() },
              remote: true,
            };
          });
          if (own && claimed) yield* turns.typed(own.id);
          const open = (yield* Ref.get(state.refs.streams)).get("remote:");
          if (!open) return;
          const entry = { ...open.entry, text: open.entry.text + event.delta } as Streamed;
          yield* Ref.set(
            state.refs.streams,
            new Map(yield* Ref.get(state.refs.streams)).set("remote:", { ...open, entry }),
          );
          yield* sink.record(entry, false);
          return;
        }
        case "tool": {
          if (!(yield* records.owns(event, session))) return;
          const parent = records.parentId(event.parent, session);
          const key = toolEntryId(session, event.call);
          const previous = yield* records.toolRecord(key);
          // Updating an earlier call from outside the active turn must not
          // split a currently streaming foreground reply.
          const outOfTurn = event.turn === null && previous !== undefined;
          if (!outOfTurn) yield* records.endStreams(parent);
          // A call the agent starts after a steer has read it.
          if (!parent && !previous) yield* turns.read();
          const { images, ...report } = event.report;
          const kept = images?.length ? yield* sink.keepImages(images) : [];
          let reported = applyToolReport(
            previous,
            { ...report, images: kept },
            {
              id: key,
              turn: event.turn,
              ...(parent ? { parent } : {}),
              at: Date.now(),
              engine: sourceEngine,
              session,
            },
          );
          const early = (yield* Ref.get(withdrawnEarly)).get(key);
          if (early && reported.parent) reported = { ...reported, ended: withdrawal(early) };
          if (reported.status === "failed" && reported.subagent) {
            const stop = (yield* Ref.get(subagentStops)).get(key);
            if (reported.subagent.state === "running")
              reported = {
                ...reported,
                subagent: {
                  ...reported.subagent,
                  state: stop?.accepted ? "stopped" : "failed",
                  endedAt: yield* Clock.currentTimeMillis,
                },
              };
            if (stop) {
              stop.ended = true;
              if (stop.accepted)
                yield* Ref.update(subagentStops, (stops) => withoutKey(stops, key));
            }
            yield* records.endStreams(key);
            yield* records.closeTools("cancelled", (call) => Effect.succeed(call.parent === key));
          }
          if (final(reported.status)) {
            yield* Ref.set(state.refs.tools, withoutKey(yield* Ref.get(state.refs.tools), key));
            // Its result goes to the engine's next request, with what was steered meanwhile.
            if (!parent && !outOfTurn) yield* turns.boundary();
          } else
            yield* Ref.set(
              state.refs.tools,
              new Map(yield* Ref.get(state.refs.tools)).set(key, { call: reported, from }),
            );
          // Written when it starts and when it ends, shown at every step between.
          yield* sink.record(reported, !previous || final(reported.status));
          // One kept for this call is spent; one that came during the append is written.
          const late = yield* Ref.modify(withdrawnEarly, (all) => [
            all.get(key),
            withoutKey(all, key),
          ]);
          if (late && reported.ended === undefined) yield* records.requestWithdrawn(key, late);
          return;
        }
        case "under-call":
          return yield* records.showOn(toolEntryId(session, event.call), event.id, event.shows);
        case "tool-output": {
          if (!(yield* records.owns(event, session))) return;
          const key = toolEntryId(session, event.call);
          const previous = yield* records.toolRecord(key);
          if (!previous) return;
          const next = appendToolOutput(previous, event.chunk);
          if (!final(next.status))
            yield* Ref.set(
              state.refs.tools,
              new Map(yield* Ref.get(state.refs.tools)).set(key, { call: next, from }),
            );
          yield* sink.record(next, false);
          return;
        }
        case "subagent": {
          // Its life is its own: it ends after its call, and after its turn,
          // when it runs in the background, so neither's end drops it.
          const key = toolEntryId(session, event.call);
          const previous = yield* records.toolRecord(key);
          if (!previous) return;
          // A failed call cannot start or reopen a helper it already ended,
          // unless a new run of that helper starts (`started`).
          if (
            !event.started &&
            previous.status === "failed" &&
            event.state === "running" &&
            previous.subagent &&
            previous.subagent.state !== "running"
          )
            return;
          let stop = (yield* Ref.get(subagentStops)).get(key);
          if (event.started || (event.state === "running" && stop?.ended)) {
            yield* Ref.update(subagentStops, (stops) => withoutKey(stops, key));
            stop = undefined;
          }
          // Only this run's accepted Stop latches its outcome. An engine's
          // own interruption never creates a latch from the saved state.
          // A failed call's unstarted running event stays failed ("start after
          // failure"), while a new run (`started`) or one already reopened runs
          // afresh.
          const life = stop?.accepted
            ? "stopped"
            : previous.status === "failed" &&
                event.state === "running" &&
                !event.started &&
                previous.subagent?.state !== "running"
              ? "failed"
              : event.state;
          const reopened =
            life === "running" &&
            (event.started === true ||
              (previous.subagent !== undefined && previous.subagent.state !== "running"));
          const next: ToolEntry = {
            ...previous,
            ...(reopened && previous.status === "failed" && event.report === undefined
              ? { output: undefined, outputChars: undefined }
              : {}),
            ...(event.report !== undefined ? keptOutput(event.report) : {}),
            subagent: {
              ...previous.subagent,
              ...(event.description ? { description: subagentLine(event.description) } : {}),
              ...(event.runs ? { runs: { ...previous.subagent?.runs, ...event.runs } } : {}),
              ...(reopened
                ? { summary: event.summary ? subagentLine(event.summary) : undefined }
                : event.summary
                  ? { summary: subagentLine(event.summary) }
                  : {}),
              state: life,
              // Given more work, its time is the new run's.
              ...(reopened ? { startedAt: yield* Clock.currentTimeMillis } : {}),
              ...(life === "running"
                ? { endedAt: undefined }
                : { endedAt: previous.subagent?.endedAt ?? (yield* Clock.currentTimeMillis) }),
            },
          };
          if ((yield* Ref.get(state.refs.tools)).has(key))
            yield* Ref.set(
              state.refs.tools,
              new Map(yield* Ref.get(state.refs.tools)).set(key, { call: next, from }),
            );
          // Its words end with it.
          if (life !== "running") yield* records.endStreams(key);
          yield* sink.record(next, previous.subagent?.state !== life);
          // Its calls still open end with it.
          if (life !== "running")
            yield* records.closeTools(life === "done" ? "completed" : "cancelled", (call) =>
              Effect.succeed(call.parent === key),
            );
          if (event.state !== "running" && stop) {
            stop.ended = true;
            if (stop.accepted) yield* Ref.update(subagentStops, (stops) => withoutKey(stops, key));
          }
          return;
        }
        case "plan": {
          const turn = event.turn;
          if (turn === null || event.parent || !(yield* records.owns(event, session))) return;
          const id = `plan:${turn}`;
          const previous = yield* Ref.get(state.refs.plan);
          const plan: PlanEntry = {
            kind: "plan",
            id,
            at: previous?.id === id ? previous.at : Date.now(),
            turn,
            steps: event.steps.map(({ content, status }) => ({ content, status })),
            engine: sourceEngine,
          };
          yield* Ref.set(state.refs.plan, plan);
          yield* sink.record(plan, true);
          return;
        }
        case "proposal": {
          const turn = event.turn;
          if (turn === null || event.parent || !(yield* records.owns(event, session))) return;
          yield* records.endStreams(undefined);
          const id = `proposal:${session}:${event.id}`;
          yield* Ref.set(
            state.refs.plans,
            new Map(yield* Ref.get(state.refs.plans)).set(id, event.id),
          );
          for (const before of yield* sink.openPlans())
            if (before.id !== id) yield* sink.record({ ...before, state: "refined" }, true);
          yield* sink.record(
            {
              kind: "proposal",
              id,
              at: Date.now(),
              turn,
              text: event.text,
              state: "open",
              engine: sourceEngine,
            },
            true,
          );
          return;
        }
        case "compaction": {
          const running = yield* Ref.get(state.refs.compaction);
          const entry: CompactionEntry = {
            kind: "compaction",
            id: running?.id ?? randomUUID(),
            at: running?.at ?? Date.now(),
            turn: running?.turn ?? event.turn,
            state: event.state,
            ...((event.trigger ?? running?.trigger)
              ? { trigger: event.trigger ?? running?.trigger }
              : {}),
            ...((event.before ?? running?.before)
              ? { before: event.before ?? running?.before }
              : {}),
            ...(event.after !== undefined ? { after: event.after } : {}),
            engine: sourceEngine,
          };
          yield* Ref.set(state.refs.compaction, event.state === "running" ? entry : undefined);
          yield* sink.record(entry, true);
          return;
        }
        default:
          return;
      }
    }),

    /** Whether an event's work is still its owner's to record: work outside
     * any turn; the running turn's, until Stop; a subagent's, by its call,
     * while that subagent runs, whichever turn runs now. A turn that ended,
     * or one being stopped, says nothing more. */
    owns: Effect.fn("Turns.owns")(function* (
      event: { turn: string | null; parent?: string },
      session: string,
    ): Effect.fn.Return<boolean> {
      if (event.parent !== undefined) {
        const state = yield* records.subagentOf(records.parentId(event.parent, session));
        return state === undefined || state === "running";
      }
      if (event.turn === null) return true;
      const running = yield* current;
      return running?.id === event.turn && running.work._tag === "Working";
    }),

    /** A helper's row, the record of the call that started it, as its one
     * writer (`Helpers`) reads it from the helper's own conversation: false
     * when this conversation holds no such record. */
    helperRow: Effect.fn("Turns.helperRow")(function* (
      key: string,
      row: HelperRow,
    ): Effect.fn.Return<boolean> {
      const previous = yield* records.toolRecord(key);
      if (!previous) return false;
      const before = previous.subagent;
      const next: ToolEntry = {
        ...previous,
        ...(row.report !== undefined ? keptOutput(row.report) : {}),
        subagent: {
          helper: row.helper,
          description: subagentLine(row.description),
          ...(row.runs ? { runs: row.runs } : before?.runs ? { runs: before.runs } : {}),
          ...(row.summary ? { summary: subagentLine(row.summary) } : {}),
          state: row.state,
          ...(row.waits ? { waits: true as const } : {}),
          ...(row.asks && row.state === "running" ? { asks: row.asks } : {}),
          ...(row.unheard && row.state === "running" ? { unheard: row.unheard } : {}),
          ...(row.startedAt !== undefined ? { startedAt: row.startedAt } : {}),
          ...(row.state === "running"
            ? {}
            : { endedAt: row.endedAt ?? before?.endedAt ?? (yield* Clock.currentTimeMillis) }),
        },
      };
      if ((yield* Ref.get(state.refs.tools)).has(key)) {
        const open = (yield* Ref.get(state.refs.tools)).get(key);
        if (open)
          yield* Ref.set(
            state.refs.tools,
            new Map(yield* Ref.get(state.refs.tools)).set(key, { ...open, call: next }),
          );
      }
      // A row's live words aren't kept until its state moves, but one on
      // another computer's are: they change only as a follow brings news.
      yield* sink.record(
        next,
        before?.state !== row.state || row.report !== undefined || typeof row.helper !== "string",
      );
      return true;
    }),

    /** The record a helper's start is drawn on: the engine's own call `key`,
     * once it is written, else a row of its own in the turn that runs, as a
     * card is where the engine names no call. */
    helperCall: Effect.fn("Turns.helperCall")(function* (
      key: string | undefined,
    ): Effect.fn.Return<string> {
      if (key !== undefined && (yield* records.toolRecord(key))) return key;
      const running = (yield* current)?.id;
      // In its own turn, the agent's words before it end there.
      if (running !== undefined) yield* records.endStreams(undefined);
      const id = `helper-call:${randomUUID()}`;
      yield* sink.record(
        {
          kind: "tool",
          id,
          at: yield* Clock.currentTimeMillis,
          turn: running ?? null,
          title: MATTER_TOOL_TITLES[MATTER_TOOLS.subagentStart],
          status: "completed",
          toolKind: "other",
          engine,
        },
        true,
      );
      return id;
    }),

    /** The life of the subagent the call `key` started, as last reported. */
    subagentOf: Effect.fn("Turns.subagentOf")(function* (
      key: string | undefined,
    ): Effect.fn.Return<NonNullable<ToolEntry["subagent"]>["state"] | undefined> {
      return key === undefined ? undefined : (yield* records.toolRecord(key))?.subagent?.state;
    }),

    /** Whether the call with the record `key` is the work of a running subagent,
     * which outlives the turn that started it. */
    underRunningSubagent: Effect.fn("Turns.underRunningSubagent")(function* (
      key: string | undefined,
    ): Effect.fn.Return<boolean> {
      const call = key === undefined ? undefined : yield* records.toolRecord(key);
      return (yield* records.subagentOf(call?.parent)) === "running";
    }),

    /** Whether a call is its turn's to end: a running subagent's go on after it. */
    turnsCall: Effect.fn("Turns.turnsCall")(function* (
      call: ToolEntry,
      turn: string,
    ): Effect.fn.Return<boolean> {
      return call.turn === turn && (yield* records.subagentOf(call.parent)) !== "running";
    }),

    /** The record a parent's call has, as Matter keys it, on `session`. */
    parentId(parent: string | undefined, session: string) {
      return parent === undefined ? undefined : toolEntryId(session, parent);
    },

    /** What main shows under the call `key`, whenever it comes, its turn ended
     * or not. The conversation holds the call of a card that runs, by main's
     * ID, until its last showing: the engine that paired them may have rested
     * by then, as a long task's may. */
    showOn: Effect.fn("Turns.showOn")(function* (
      key: string,
      id: string,
      shows: CallShows,
    ): Effect.fn.Return<void> {
      if ("card" in shows && shows.card?.phase === "running") {
        yield* Ref.set(state.refs.cardCalls, withoutKey(yield* Ref.get(state.refs.cardCalls), id));
        yield* Ref.set(
          state.refs.cardCalls,
          new Map(yield* Ref.get(state.refs.cardCalls)).set(id, key),
        );
      } else
        yield* Ref.set(state.refs.cardCalls, withoutKey(yield* Ref.get(state.refs.cardCalls), id));
      const recorded = yield* records.toolRecord(key);
      if (!recorded) return;
      const next = showing(recorded, shows);
      const open = (yield* Ref.get(state.refs.tools)).get(key);
      if (open)
        yield* Ref.set(
          state.refs.tools,
          new Map(yield* Ref.get(state.refs.tools)).set(key, { ...open, call: next }),
        );
      yield* sink.record(next, true);
    }),

    /** Shows `shown` where what it updates was drawn: on the call a running
     * card was drawn under, or in the row of its own its call has. False when
     * this conversation holds neither, and an engine has to join it. */
    showAgain: Effect.fn("Turns.showAgain")(function* (
      shown: UnderCall,
    ): Effect.fn.Return<boolean> {
      const key = (yield* Ref.get(state.refs.cardCalls)).get(shown.id);
      if (key !== undefined) {
        yield* records.showOn(key, shown.id, shown.shows);
        return true;
      }
      if ((yield* sink.recorded(cardRowId(shown.id)))?.kind !== "card") return false;
      yield* records.showAsRow(shown);
      return true;
    }),

    /** What main shows where the engine names no call of its own for Matter
     * to show it under: a row of its own in the turn the call was made in
     * (`UnderCall.turn`, said as the call started), however late it comes,
     * one for each of Matter's calls, written again in place as the call
     * shows more. Nothing says which of the engine's steps it is: it sits
     * under none. A card taken away that never drew has no row to go from. */
    showAsRow: Effect.fn("Turns.showAsRow")(function* (shown: UnderCall): Effect.fn.Return<void> {
      const id = cardRowId(shown.id);
      const recorded = yield* sink.recorded(id);
      const row = recorded?.kind === "card" ? recorded : undefined;
      if (!row && "card" in shown.shows && !shown.shows.card) return;
      // In its own turn still running, the agent's words before it end there
      // and what it says next starts below it; another turn's are left be.
      const running = (yield* current)?.id;
      if (!row && shown.turn !== null && shown.turn === running)
        yield* records.endStreams(undefined);
      const made: CardRowEntry = {
        kind: "card",
        id,
        at: Date.now(),
        turn: shown.turn,
        owner: shown.owner,
        tool: shown.tool,
        engine,
      };
      yield* sink.record(showing(row ?? made, shown.shows), true);
    }),

    toolRecord: Effect.fn("Turns.toolRecord")(function* (key: string) {
      const recorded = yield* sink.recorded(key);
      return (
        (yield* Ref.get(state.refs.tools)).get(key)?.call ??
        (recorded?.kind === "tool" ? recorded : undefined)
      );
    }),

    /** A helper's unanswered card went away. Its exact asking step keeps
     * why, including in the open tool cache that later reports update. */
    requestWithdrawn: Effect.fn("Turns.requestWithdrawn")(function* (
      key: string,
      kind: "approval" | "question",
    ): Effect.fn.Return<void> {
      const previous = yield* records.toolRecord(key);
      if (!previous) {
        yield* Ref.update(withdrawnEarly, (all) => {
          const next = new Map(all).set(key, kind);
          for (const oldest of next.keys()) {
            if (next.size <= EARLY_WITHDRAWALS) break;
            next.delete(oldest);
          }
          return next;
        });
        return;
      }
      if (!previous?.parent) return;
      const next = { ...previous, ended: withdrawal(kind) };
      const open = (yield* Ref.get(state.refs.tools)).get(key);
      if (open)
        yield* Ref.set(
          state.refs.tools,
          new Map(yield* Ref.get(state.refs.tools)).set(key, { ...open, call: next }),
        );
      yield* sink.record(next, true);
    }),

    /** Text joins the stream `slot` while it comes from the same engine
     * message; another message ends the one before it. */
    stream: Effect.fn("Turns.stream")(function* (
      slot: string,
      source: string,
      create: (id: string, at: number) => Streamed,
    ): Effect.fn.Return<void> {
      const open = (yield* Ref.get(state.refs.streams)).get(slot);
      if (open?.source === source) return;
      if (open) {
        yield* Ref.set(state.refs.streams, withoutKey(yield* Ref.get(state.refs.streams), slot));
        if (open.entry.text) yield* sink.record(open.entry, true);
      }
      yield* Ref.set(
        state.refs.streams,
        new Map(yield* Ref.get(state.refs.streams)).set(slot, {
          source,
          entry: create(randomUUID(), Date.now()),
        }),
      );
    }),

    /** Ends one stream, written whole. */
    close: Effect.fn("Turns.close")(function* (slot: string): Effect.fn.Return<void> {
      const open = (yield* Ref.get(state.refs.streams)).get(slot);
      yield* Ref.set(state.refs.streams, withoutKey(yield* Ref.get(state.refs.streams), slot));
      if (open?.entry.text) yield* sink.record(open.entry, true);
    }),

    /** Ends the text streaming beside a tool call: its writer's, at its depth. */
    endStreams: Effect.fn("Turns.endStreams")(function* (
      parent: string | undefined,
    ): Effect.fn.Return<void> {
      for (const [slot, open] of yield* Ref.get(state.refs.streams)) {
        const depth = open.entry.kind === "user" ? "" : (open.entry.parent ?? "");
        if (depth !== (parent ?? "")) continue;
        yield* Ref.set(state.refs.streams, withoutKey(yield* Ref.get(state.refs.streams), slot));
        if (open.entry.text) yield* sink.record(open.entry, true);
      }
    }),

    /** Ends the calls still open that `ours` picks. */
    closeTools: Effect.fn("Turns.closeTools")(function* (
      status: "completed" | "cancelled" | "interrupted",
      ours: (call: ToolEntry, from: UpdateSource) => Effect.Effect<boolean>,
    ): Effect.fn.Return<void> {
      for (const [key, { call, from }] of yield* Ref.get(state.refs.tools))
        if (yield* ours(call, from)) {
          yield* Ref.set(state.refs.tools, withoutKey(yield* Ref.get(state.refs.tools), key));
          yield* sink.record({ ...call, status }, true);
        }
    }),

    /** Ends what is streaming, as a turn starts or ends: all but the words of a
     * subagent still at work, whose message isn't that turn's to cut. */
    endAllStreams: Effect.fn("Turns.endAllStreams")(function* (): Effect.fn.Return<void> {
      for (const [slot, { entry }] of yield* Ref.get(state.refs.streams)) {
        const parent = entry.kind === "user" ? undefined : entry.parent;
        if ((yield* records.subagentOf(parent)) === "running") continue;
        yield* Ref.set(state.refs.streams, withoutKey(yield* Ref.get(state.refs.streams), slot));
        if (entry.text) yield* sink.record(entry, true);
      }
    }),

    /** Capture the exact run before asking its engine to stop. A new run
     * invalidates the acceptance; the engine's answer never holds the lane. */
    prepareSubagentStop: Effect.fn("Turns.prepareSubagentStop")(function* (
      key: string,
    ): Effect.fn.Return<Effect.Effect<void>> {
      const stops = yield* Ref.get(subagentStops);
      const run = stops.get(key) ?? { accepted: false, ended: false };
      yield* Ref.set(subagentStops, new Map(stops).set(key, run));
      return Effect.gen(function* () {
        if ((yield* Ref.get(subagentStops)).get(key) !== run) return;
        run.accepted = true;
        yield* records.endSubagent(key, true);
        if (run.ended) yield* Ref.update(subagentStops, (stops) => withoutKey(stops, key));
      });
    }),

    /** The subagent the call `key` started is over: its Stop was accepted,
     * or its connection ended and nothing can report its ending now. */
    endSubagent: Effect.fn("Turns.endSubagent")(function* (
      key: string,
      accepted = false,
    ): Effect.fn.Return<void> {
      const previous = yield* records.toolRecord(key);
      if (!previous?.subagent || (!accepted && previous.subagent.state !== "running")) return;
      if (previous.subagent.state === "stopped") return;
      const next: ToolEntry = {
        ...previous,
        subagent: {
          ...previous.subagent,
          state: "stopped",
          endedAt: yield* Clock.currentTimeMillis,
        },
      };
      const known = (yield* Ref.get(state.refs.tools)).get(key);
      if (known)
        yield* Ref.set(
          state.refs.tools,
          new Map(yield* Ref.get(state.refs.tools)).set(key, { ...known, call: next }),
        );
      yield* records.endStreams(key);
      yield* sink.record(next, true);
      yield* records.closeTools("cancelled", (call) => Effect.succeed(call.parent === key));
    }),
  };
  return records;
}

/** `record` showing `shows`: its card, or why the card that drew while its
 * call ran went (`ended`), its gluons and the window it opened, each kept
 * until shown anew. */
function showing<Shown extends ToolEntry | CardRowEntry>(record: Shown, shows: CallShows): Shown {
  const { card: _, ended: __, ...rest } = record;
  const card = "card" in shows ? shows.card : record.card;
  const ended = !("card" in shows) ? record.ended : shows.card ? undefined : shows.ended;
  return {
    ...rest,
    ...(card ? { card } : {}),
    ...(ended !== undefined ? { ended } : {}),
    ...("gluons" in shows && shows.gluons ? { gluons: shows.gluons } : {}),
    ...(shows.opened ? { opened: shows.opened } : {}),
  } as Shown;
}
