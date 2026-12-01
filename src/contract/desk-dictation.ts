// What dictation's two halves pass each other, as data: the values of its
// entries in the desk's table (`DESK.calls.dictation`, `DESK.events.dictation`).
import * as Schema from "effect/Schema";

/** A take, by the id the server gave it. */
export const takeSchema = Schema.String.check(Schema.isUUID(4));
/** What the engine heard: Unicode text, as the codec's UTF-8 carries it whole. */
export const heardSchema = Schema.String.check(Schema.makeFilter((text) => text.isWellFormed()));

/** What the focused element is to dictation. */
export const fieldKindSchema = Schema.Literals(["text", "secret", "none"]);
export type FieldKind = typeof fieldKindSchema.Type;

/** How a write went: `moved`, focus is no longer on the take's field;
 * `refused`, the field took no text. */
export const writeResultSchema = Schema.Literals(["written", "moved", "refused"]);
export type WriteResult = typeof writeResultSchema.Type;

/** What the key machine asks of dictation. `aside`: the take ends and what
 * it heard is kept to copy, never written, as the field may have changed
 * under it (a shortcut, the window left). */
const keyEffectSchema = Schema.Literals([
  "start-held",
  "start-hands-free",
  "write",
  "aside",
  "cancel",
]);
export type KeyEffect = typeof keyEffectSchema.Type;

/** What the shell tells the server, in the order it happened: what the key
 * machine made of a key; `other-key`, a key that isn't dictation's was
 * pressed, which takes a note off the card; `toggled`, the message box's mic
 * was pressed. */
export const dictationEventSchema = Schema.Literals([
  ...keyEffectSchema.literals,
  "other-key",
  "toggled",
]);
export type DictationEvent = typeof dictationEventSchema.Type;

/** The microphone as the system grants it to Matter. */
export const microphoneSchema = Schema.Literals(["granted", "denied", "not-determined"]);
