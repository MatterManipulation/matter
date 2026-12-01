import { type ConversationAddress, targetKey } from "../../sdk/conversations.ts";
import { perConversation } from "./per-conversation.ts";
import { FOLDS_KEPT } from "./place-limits.ts";
import { keptSchema } from "./place-schema.ts";
import type { ConversationPlace } from "./Transcript.tsx";
import { type WindowStorage, windowStore } from "./window-store.ts";

// Browser storage is scoped to this Matter home; its format has the same
// owner as the files in the home, and accepts only the current shape.
const PREFIX = "matter:ui:place:v1:";
/** The most conversations whose place is kept: past it, the one left longest ago goes. */
export const PLACES_KEPT = 100;
/** The most folds kept for one conversation: past it, the first the person touched goes. */
export { FOLDS_KEPT };
/** Scrolling writes many places a second: the window keeps the latest this long, then writes it. */
export const PLACE_WRITE_MS = 250;
const places = windowStore(PREFIX, keptSchema, PLACES_KEPT);
const storage = (): WindowStorage | undefined => globalThis.localStorage;

/** A quark conversation started again has a different place; a helper's is
 * its own (its key holds its parent's life). */
function keyOf(computer: string, owner: ConversationAddress): string | undefined {
  switch (owner.kind) {
    case "side":
      return undefined;
    case "quark":
      return JSON.stringify([computer, targetKey(owner), owner.record]);
    case "helper":
    case "matter":
      return JSON.stringify([computer, targetKey(owner)]);
  }
}

function read(key: string): ConversationPlace {
  const data = places.read(key, storage());
  return data
    ? { folds: new Map(data.folds), ...(data.scroll ? { scroll: data.scroll } : {}) }
    : { folds: new Map() };
}

function write(key: string, place: ConversationPlace, now: number) {
  for (const [fold] of place.folds) {
    if (place.folds.size <= FOLDS_KEPT) break;
    place.folds.delete(fold);
  }
  places.write(
    key,
    { folds: [...place.folds], ...(place.scroll ? { scroll: place.scroll } : {}), at: now },
    storage(),
  );
}

/** Places changed since the last write, by their key, written together. */
const unwritten = new Map<string, ConversationPlace>();
let timer: ReturnType<typeof setTimeout> | undefined;
function writeAll() {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  const now = Date.now();
  for (const [key, place] of unwritten) write(key, place, now);
  unwritten.clear();
}
// A window that closes writes what waits first.
globalThis.addEventListener?.("pagehide", writeAll);

/** One place for each life of a conversation while Matter's window runs,
 * read from window storage as it is first asked for. */
const lives = perConversation(() => new Map<string, ConversationPlace>());

/**
 * Where the person left a conversation and what they opened and closed in
 * it (`ConversationPlace`): the same for every window that draws that life
 * of it, kept in window storage across restarts. A side question's lasts
 * only as long as Matter's window.
 */
export function conversationPlace(computer: string, owner: ConversationAddress): ConversationPlace {
  const key = keyOf(computer, owner);
  const all = lives(computer, owner);
  const name = key ?? targetKey(owner);
  let place = all.get(name);
  if (!place) {
    const made: ConversationPlace = key ? read(key) : { folds: new Map() };
    if (key)
      made.changed = () => {
        unwritten.set(key, made);
        timer ??= setTimeout(writeAll, PLACE_WRITE_MS);
      };
    place = made;
    all.set(name, place);
  }
  return place;
}

/** Every place kept, gone: as a test that draws Matter's own starts. */
export function forgetKeptPlaces() {
  writeAll();
  const kept = storage();
  if (!kept) return;
  places.clear(kept);
}
