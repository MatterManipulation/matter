import type { UnderCall } from "../protocol.ts";
import type { EngineEvent } from "./engine.ts";

/** The most of what main shows, and calls naming one, waiting for the other half. */
const WAITING = 32;
/** The most calls of Matter's endpoint kept as reported, past their call's
 * and their turn's end, for what main shows of them late. */
const REPORTED = 128;

/**
 * What main shows under an engine's calls, each joined to its call once
 * both are known, whichever comes first: by the call its request named
 * (`UnderCall.call`, Claude's and Codex's), once the engine reported that
 * call where the request said (Codex's thread); otherwise by its ID, which a
 * Codex that named no call on its request gets back in its call's result.
 * What the engine reported is kept past the call's and the turn's end, so
 * what main shows late still joins. One whose other half never comes is let
 * go of, the oldest first: a request naming a call this session never
 * reports, another session's included, never joins.
 */
export class UnderCallJoin {
  /** Calls the engine reported, by ID, with where (Codex's thread; `""` for
   * an engine with one place). */
  private reported = new Map<string, string>();
  /** What waits for the call its request named, by that call. */
  private asked = new Map<string, { shown: UnderCall; where: string }>();
  /** What waits for a call whose result names it, by its ID. */
  private shown = new Map<string, UnderCall>();
  /** Calls whose result named what hasn't come, by its ID. */
  private calls = new Map<string, string>();

  /** What main shows under a call: the call it joins now, or none while it
   * waits. `named` is the engine's call its request named and where, as this
   * engine's driver read them, which it joins once the engine reported that
   * call there. */
  join(shown: UnderCall, named: { call: string; where: string } | undefined): string | undefined {
    if (named !== undefined) {
      if (this.reported.get(named.call) === named.where) return named.call;
      kept(this.asked, named.call, { shown, where: named.where }, WAITING);
      return undefined;
    }
    const call = this.calls.get(shown.id);
    if (call !== undefined) {
      this.calls.delete(shown.id);
      return call;
    }
    kept(this.shown, shown.id, shown, WAITING);
    return undefined;
  }

  /** The engine reported `call` `where`, its result naming what it shows
   * `named` when it does: what waits for it, if it came already. A request
   * that named it somewhere else keeps waiting, for a call reported there. */
  call(call: string, where: string, named?: string): UnderCall | undefined {
    kept(this.reported, call, where, REPORTED);
    const asked = this.asked.get(call);
    if (asked?.where === where) {
      this.asked.delete(call);
      return asked.shown;
    }
    if (named === undefined) return undefined;
    const shown = this.shown.get(named);
    this.shown.delete(named);
    if (!shown) kept(this.calls, named, call, WAITING);
    return shown;
  }
}

/** The event for what main shows under `call`, joined to it. */
export const shownUnder = (
  call: string,
  { id, shows }: UnderCall,
): Extract<EngineEvent, { kind: "under-call" }> => ({
  kind: "under-call",
  call,
  id,
  shows,
});

/** Keeps `value` under `key`, the oldest out past `most`. */
function kept<Value>(map: Map<string, Value>, key: string, value: Value, most: number) {
  map.delete(key);
  map.set(key, value);
  for (const oldest of map.keys()) {
    if (map.size <= most) break;
    map.delete(oldest);
  }
}
