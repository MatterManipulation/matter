import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CodexEvents, type Taken } from "../src/agent/drivers/codex-events.ts";
import type { EngineEvent } from "../src/agent/drivers/engine.ts";

/** An app's call its conversation lets go. */

/** A line of the protocol, Codex's or Matter's, with what the tests read of it. */
export interface Line {
  method: string;
  id?: number;
  params: {
    threadId?: string;
    turnId?: string;
    turn?: { id: string; [field: string]: unknown };
    capabilities?: unknown;
    [field: string]: unknown;
  };
}

/** A recorded session of `codex app-server`, trimmed: Codex's lines in order.
 * Matter's turn sent its message as `turn-1`, and a steered one as `steer-1`. */
export function recorded(name: string): Line[] {
  return readFileSync(resolve("tests/fixtures/codex-driver", `${name}.jsonl`), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

/** The recorded session's own thread: its first line's. */
export function rootOf(lines: Line[]): string {
  const root = lines[0]?.params.threadId;
  if (!root) throw new Error("The recording starts with no thread");
  return root;
}

/** The recorded session's first turn: its first line's. */
export function firstTurnOf(lines: Line[]): string {
  const turn = lines[0]?.params.turn?.id;
  if (!turn) throw new Error("The recording starts with no turn");
  return turn;
}

/** Feeds a recording's notifications to a fresh table, as Matter's turn
 * `turn-1`, which Codex answered with the recording's first turn before its
 * notifications, up to the line `until` picks. `fresh` is false for a
 * recording of a thread's later turn. */
export function replay(name: string, until: (line: Line) => boolean = () => false, fresh = true) {
  const lines = recorded(name);
  const root = rootOf(lines);
  const logs: string[] = [];
  const table = new CodexEvents(root, "/work", fresh, (text) => logs.push(text));
  table.starting("turn-1");
  table.begun("turn-1", firstTurnOf(lines));
  const events: EngineEvent[] = [];
  let ended: ReturnType<typeof endedIn>;
  let stopped: Line | undefined;
  for (const line of lines) {
    if (until(line)) {
      stopped = line;
      break;
    }
    if (line.id !== undefined) continue;
    const taken = table.take(line.method, line.params);
    events.push(...taken.events);
    ended ??= endedIn(taken);
  }
  return { table, events, ended, logs, stopped, root };
}

export const ofKind = <K extends EngineEvent["kind"]>(events: EngineEvent[], kind: K) =>
  events.filter((event): event is Extract<EngineEvent, { kind: K }> => event.kind === kind);

/** The turn a notification's events start, and the one they end, with how. */
export const startedIn = (taken: Taken) => ofKind(taken.events, "turn-started")[0]?.turn;
export function endedIn(taken: Taken) {
  const [ended] = ofKind(taken.events, "turn-ended");
  return ended && { turn: ended.turn, end: ended.end };
}

/** Each message's text, as its deltas add up. */
export function texts(events: EngineEvent[]) {
  const said = new Map<string, string>();
  for (const event of ofKind(events, "text"))
    said.set(event.message, (said.get(event.message) ?? "") + event.delta);
  return said;
}
